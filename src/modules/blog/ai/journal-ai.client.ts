import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleGenAI, Part, Schema } from '@google/genai';
import { readFile } from 'fs/promises';
import { join } from 'path';
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Sharp's callable CommonJS export needs import assignment with esModuleInterop:false.
import sharp = require('sharp');
import { getRequestSessionContext } from '../../../common/context/request-context';
import { AiFeature } from '../../ai-usage/ai-features';
import { AiUsageService } from '../../ai-usage/ai-usage.service';
import { toUploadPath } from '../journal-document.util';

/** Photos sent to the model per request; the rest are still placed in the entry, just unseen. */
export const MAX_AI_PHOTOS = 12;
const AI_PHOTO_EDGE = 1024;

export interface JsonRequest {
  feature: AiFeature;
  userId: number;
  parts: Part[];
  schema: Schema;
  temperature: number;
  maxOutputTokens: number;
}

const unavailable = (code: 'AI_UNAVAILABLE' | 'AI_DISABLED') =>
  new ServiceUnavailableException({
    code,
    message: 'The AI assistant is not available right now',
  });

/**
 * The Journal's only door to the AI provider. Missing GEMINI_API_KEY means "feature disabled",
 * never a startup failure (same rule as the other AI services).
 */
@Injectable()
export class JournalAiClient {
  private readonly logger = new Logger(JournalAiClient.name);
  private readonly client: GoogleGenAI | null;
  private readonly model: string;

  constructor(
    config: ConfigService,
    private readonly aiUsage: AiUsageService,
  ) {
    const apiKey = config.get<string>('GEMINI_API_KEY');
    this.model = config.get<string>('GEMINI_MODEL') || 'gemini-3.6-flash';
    this.client = apiKey ? new GoogleGenAI({ apiKey }) : null;
  }

  get enabled(): boolean {
    return !!this.client;
  }

  /** Runs one JSON request under the AI usage guard. Only a parseable answer counts as a successful call. */
  async json<T>(request: JsonRequest): Promise<T> {
    const client = this.client;
    if (!client) throw unavailable('AI_DISABLED');
    const ctx = getRequestSessionContext();
    try {
      const result = await this.aiUsage.run<T>(
        {
          feature: request.feature,
          userId: request.userId,
          orgId: ctx?.type === 'business' ? ctx.orgId : null,
          provider: 'gemini',
          model: this.model,
        },
        async () => {
          const response = await client.models.generateContent({
            model: this.model,
            contents: [{ role: 'user', parts: request.parts }],
            config: {
              responseMimeType: 'application/json',
              responseSchema: request.schema,
              temperature: request.temperature,
              maxOutputTokens: request.maxOutputTokens,
              // Under the 60s default of the reverse proxy, so the user gets our message and not a 504.
              httpOptions: { timeout: 55_000 },
            },
          });
          const usage = response.usageMetadata;
          return {
            result: JSON.parse(response.text ?? '') as T,
            inputTokens: usage?.promptTokenCount ?? 0,
            outputTokens:
              (usage?.candidatesTokenCount ?? 0) +
              (usage?.thoughtsTokenCount ?? 0),
          };
        },
      );
      return result as T;
    } catch (err) {
      // Quota errors keep their own status and body.
      if ((err as { getStatus?: unknown })?.getStatus) throw err;
      this.logger.error(
        `Journal AI call failed (${request.feature}): ${(err as Error)?.message}`,
      );
      throw unavailable('AI_UNAVAILABLE');
    }
  }

  /** A downscaled copy of an uploaded journal photo, or null when it can't be read. */
  async photoPart(src: string): Promise<Part | null> {
    const path = toUploadPath(src);
    if (!path) return null;
    try {
      return await this.photoPartFromBuffer(
        await readFile(join(process.cwd(), path)),
      );
    } catch (err) {
      this.logger.warn(
        `Could not read a journal photo for AI: ${(err as Error)?.message}`,
      );
      return null;
    }
  }

  /** Same downscale for an image that is not a local journal upload (e.g. a trip photo from R2). Null when unreadable. */
  async photoPartFromBuffer(buffer: Buffer): Promise<Part | null> {
    try {
      const data = await sharp(buffer)
        .rotate()
        .resize({
          width: AI_PHOTO_EDGE,
          height: AI_PHOTO_EDGE,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .jpeg({ quality: 75 })
        .toBuffer();
      return {
        inlineData: { mimeType: 'image/jpeg', data: data.toString('base64') },
      };
    } catch (err) {
      this.logger.warn(
        `Could not read a photo for AI: ${(err as Error)?.message}`,
      );
      return null;
    }
  }
}
