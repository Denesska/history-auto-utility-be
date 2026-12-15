import {
    BadRequestException, Injectable, Logger, ServiceUnavailableException, UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleGenAI, Type } from '@google/genai';
import { AiUsageService } from '../ai-usage/ai-usage.service';
import { AiCallReport } from '../../common/ai/ai-call-report';
import { getRequestSessionContext } from '../../common/context/request-context';
import { GeminiServiceUnavailableError } from '../document/gemini-extraction.service';
import { currencyForCountry } from '../geo/country-currency';
import { TripReceiptExtractionResultDto } from './trip-receipt.dto';
import { buildTripReceiptPrompt, buildTripReceiptSystemInstruction, TRIP_RECEIPT_PROMPT_VERSION, TripReceiptLang } from './trip-receipt.prompt';
import { RawTripReceiptExtraction, TRIP_RECEIPT_CATEGORIES } from './trip-receipt.types';

const SUPPORTED_MIME_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const FEATURE = 'trip_receipt_extract' as const;
const MAX_OUTPUT_TOKENS = 4096;
// Used after the primary model keeps returning overload errors.
const FALLBACK_MODEL = 'gemini-3.5-flash';
const GEMINI_ATTEMPT_TIMEOUT_MS = 30_000;
const GEMINI_BUDGET_MS = 60_000;
const GEMINI_RETRY_DELAY_MS = 1_500;
const LANGS: TripReceiptLang[] = ['ro', 'en', 'ru'];

const RESPONSE_SCHEMA = {
    type: Type.OBJECT,
    properties: {
        detected: { type: Type.BOOLEAN },
        category: { type: Type.STRING, enum: [...TRIP_RECEIPT_CATEGORIES], nullable: true },
        date: { type: Type.STRING, nullable: true },
        time: { type: Type.STRING, nullable: true },
        merchant_name: { type: Type.STRING, nullable: true },
        description: { type: Type.STRING, nullable: true },
        amount: { type: Type.NUMBER, nullable: true },
        currency: { type: Type.STRING, nullable: true },
        fuel_liters: { type: Type.NUMBER, nullable: true },
        city: { type: Type.STRING, nullable: true },
        country_code: { type: Type.STRING, nullable: true },
        confidence: { type: Type.NUMBER },
        warnings: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: ['detected', 'confidence', 'warnings'],
};

/**
 * Reads ONE photo/PDF of a road-trip receipt with Gemini and returns a normalised, ready-to-review expense suggestion.
 * Same overload handling (retry, fallback model, time budget), cache and AI quota as the maintenance invoice scan.
 */
@Injectable()
export class TripReceiptService {
    private readonly logger = new Logger(TripReceiptService.name);
    private readonly client: GoogleGenAI | null;
    private readonly model: string;

    constructor(
        private readonly config: ConfigService,
        private readonly aiUsage: AiUsageService,
    ) {
        const apiKey = this.config.get<string>('GEMINI_API_KEY');
        this.model = this.config.get<string>('GEMINI_MODEL') || 'gemini-3.6-flash';
        this.client = apiKey ? new GoogleGenAI({ apiKey }) : null;
        if (!this.client) this.logger.warn('GEMINI_API_KEY is not set — AI trip receipt extraction is disabled.');
    }

    async extract(
        file: Express.Multer.File | undefined,
        userId: number,
        opts: { lang?: string | null; currencyHint?: string | null } = {},
    ): Promise<TripReceiptExtractionResultDto> {
        if (!file) throw new BadRequestException('No file uploaded. Attach one file with the field name "file".');
        if (!SUPPORTED_MIME_TYPES.has(file.mimetype)) {
            throw new UnsupportedMediaTypeException(
                `File type "${file.mimetype}" is not supported. Supported formats: PDF, JPEG, PNG, WEBP.`,
            );
        }
        const lang = (opts.lang || 'ro') as TripReceiptLang;
        if (!LANGS.includes(lang)) throw new BadRequestException('lang must be one of: ro, en, ru.');
        const rawHint = opts.currencyHint?.trim();
        if (rawHint && !/^[A-Za-z]{3}$/.test(rawHint)) throw new BadRequestException('currency_hint must be a 3-letter currency code.');
        const currencyHint = rawHint ? rawHint.toUpperCase() : null;

        if (!this.client) {
            throw new ServiceUnavailableException('Receipt analysis is currently unavailable. Please fill in the expense manually.');
        }

        const ctx = getRequestSessionContext();
        const orgId = ctx?.type === 'business' ? ctx.orgId : null;
        const contentHash = this.aiUsage.hashBuffer(
            Buffer.from(`${this.aiUsage.hashBuffer(file.buffer)}#${lang}#${currencyHint ?? ''}#${TRIP_RECEIPT_PROMPT_VERSION}`),
        );
        const cached = await this.aiUsage.getCached<TripReceiptExtractionResultDto>(userId, FEATURE, contentHash);
        if (cached) return cached;
        await this.aiUsage.assertQuota(FEATURE, userId, orgId);

        const record = (r: AiCallReport) => void this.aiUsage.record({ feature: FEATURE, userId, orgId, provider: 'gemini', ...r });
        let raw: RawTripReceiptExtraction;
        try {
            raw = await this.callGemini(file, lang, currencyHint, record);
        } catch (err) {
            if (err instanceof GeminiServiceUnavailableError) {
                throw new ServiceUnavailableException(
                    'The receipt analysis service is temporarily overloaded. Please try again in a few minutes, or fill in the expense manually.',
                );
            }
            throw err;
        }

        const result = this.normalize(raw, lang);
        if (result.detected) await this.aiUsage.setCached(userId, FEATURE, contentHash, result);
        return result;
    }

    private normalize(raw: RawTripReceiptExtraction, lang: TripReceiptLang): TripReceiptExtractionResultDto {
        const str = (v: unknown, max = 200): string | null => {
            if (typeof v !== 'string') return null;
            const t = v.trim();
            return t ? t.slice(0, max) : null;
        };
        const warnings = (Array.isArray(raw.warnings) ? raw.warnings : []).map((w) => str(w, 300)).filter((w): w is string => !!w);

        const category = raw.category && (TRIP_RECEIPT_CATEGORIES as readonly string[]).includes(raw.category) ? raw.category : (raw.detected ? 'OTHER' : null);

        let date = typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date.trim()) ? raw.date.trim() : null;
        if (date) {
            const t = Date.parse(`${date}T00:00:00Z`);
            const maxT = Date.now() + 36 * 3600 * 1000; // today + 1 day (timezones)
            if (Number.isNaN(t) || t < Date.UTC(2000, 0, 1) || t > maxT) {
                date = null;
                warnings.push(TripReceiptService.dateWarning(lang));
            }
        }
        const timeMatch = typeof raw.time === 'string' ? /^(\d{1,2}):(\d{2})/.exec(raw.time.trim()) : null;
        const time = timeMatch && +timeMatch[1] < 24 && +timeMatch[2] < 60 ? `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}` : null;

        const amount = typeof raw.amount === 'number' && Number.isFinite(raw.amount) && raw.amount > 0 ? Math.round(raw.amount * 100) / 100 : null;
        const fuelLiters = typeof raw.fuel_liters === 'number' && Number.isFinite(raw.fuel_liters) && raw.fuel_liters > 0 ? raw.fuel_liters : null;

        const cc = typeof raw.country_code === 'string' && /^[A-Za-z]{2}$/.test(raw.country_code.trim()) ? raw.country_code.trim().toUpperCase() : null;
        let currency = typeof raw.currency === 'string' && /^[A-Za-z]{3}$/.test(raw.currency.trim()) ? raw.currency.trim().toUpperCase() : null;
        if (!currency && cc) currency = currencyForCountry(cc);

        const city = str(raw.city, 100);
        let countryName: string | null = null;
        if (cc) {
            try {
                countryName = new Intl.DisplayNames([lang], { type: 'region' }).of(cc) ?? null;
            } catch {
                countryName = null;
            }
            if (countryName === cc) countryName = null;
        }
        const locationName = [city, countryName].filter(Boolean).join(', ') || null;

        const confidence = typeof raw.confidence === 'number' && Number.isFinite(raw.confidence) ? Math.min(1, Math.max(0, raw.confidence)) : 0;

        return {
            detected: !!raw.detected,
            category,
            date,
            time,
            merchant_name: str(raw.merchant_name),
            description: str(raw.description, 120),
            amount,
            currency,
            fuel_liters: fuelLiters,
            city,
            country_code: cc,
            location_name: locationName,
            confidence,
            warnings,
        };
    }

    private static dateWarning(lang: TripReceiptLang): string {
        return { ro: 'Data de pe bon pare invalidă și a fost ignorată.', en: 'The date on the receipt looks invalid and was ignored.', ru: 'Дата на чеке выглядит недопустимой и была проигнорирована.' }[lang];
    }

    private async callGemini(
        file: Express.Multer.File,
        lang: TripReceiptLang,
        currencyHint: string | null,
        onUsage: (r: AiCallReport) => void,
    ): Promise<RawTripReceiptExtraction> {
        const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
            { text: buildTripReceiptPrompt(lang, currencyHint) },
            { inlineData: { mimeType: file.mimetype, data: file.buffer.toString('base64') } },
        ];

        // Transient overload (503/429/504): retry the primary model once after a short backoff, then try a fallback model.
        const models = [this.model, this.model, FALLBACK_MODEL].filter((m, i, arr) => i < 2 || m !== arr[0]);
        let lastErr: unknown;
        const deadline = Date.now() + GEMINI_BUDGET_MS;
        for (let i = 0; i < models.length; i++) {
            const remaining = deadline - Date.now();
            if (remaining < 5_000) {
                this.logger.warn(`Gemini budget (${GEMINI_BUDGET_MS}ms) exhausted — skipping remaining attempts.`);
                break;
            }
            try {
                return await this.generate(models[i], parts, lang, onUsage, Math.min(GEMINI_ATTEMPT_TIMEOUT_MS, remaining));
            } catch (err) {
                lastErr = err;
                const message = err instanceof Error ? err.message : String(err);
                if (!this.isOverload(err)) {
                    this.logger.error(`Gemini trip receipt extraction failed (${models[i]}): ${message}`);
                    throw new BadRequestException('The receipt could not be analysed. Please try a clearer photo or fill in the expense manually.');
                }
                this.logger.warn(`Gemini overloaded (${models[i]}, attempt ${i + 1}/${models.length}): ${message}`);
                if (i < models.length - 1) await new Promise((r) => setTimeout(r, GEMINI_RETRY_DELAY_MS));
            }
        }
        this.logger.error(`Gemini trip receipt extraction failed after ${models.length} attempts: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
        throw new GeminiServiceUnavailableError();
    }

    /** Transient capacity/timeout errors: 503 UNAVAILABLE, 429 RESOURCE_EXHAUSTED, 504 DEADLINE_EXCEEDED. */
    private isOverload(err: unknown): boolean {
        const message = err instanceof Error ? err.message : String(err);
        const status = (err as { status?: number; code?: number })?.status ?? (err as { code?: number })?.code;
        return [503, 429, 504].includes(status as number)
            || /"code"\s*:\s*(503|429|504)/.test(message)
            || /UNAVAILABLE|RESOURCE_EXHAUSTED|DEADLINE_EXCEEDED/.test(message);
    }

    private async generate(
        model: string,
        parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>,
        lang: TripReceiptLang,
        onUsage: (r: AiCallReport) => void,
        timeoutMs: number,
    ): Promise<RawTripReceiptExtraction> {
        let reported = false;
        try {
            const response = await this.client!.models.generateContent({
                model,
                contents: [{ role: 'user', parts }],
                config: {
                    systemInstruction: buildTripReceiptSystemInstruction(lang),
                    responseMimeType: 'application/json',
                    responseSchema: RESPONSE_SCHEMA,
                    temperature: 0,
                    maxOutputTokens: MAX_OUTPUT_TOKENS,
                    httpOptions: { timeout: timeoutMs },
                },
            });
            reported = true;
            const usage = response.usageMetadata;
            onUsage({
                model,
                inputTokens: usage?.promptTokenCount ?? 0,
                outputTokens: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0),
                status: 'ok',
            });
            return JSON.parse(response.text ?? '') as RawTripReceiptExtraction;
        } catch (err) {
            if (!reported) onUsage({ model, inputTokens: 0, outputTokens: 0, status: 'error' });
            throw err;
        }
    }
}
