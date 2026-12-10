import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleGenAI } from '@google/genai';
import { AiUsageService } from '../ai-usage/ai-usage.service';
import { getRequestSessionContext } from '../../common/context/request-context';
import { BatteryCapacityLookupRequestDto, BatteryCapacityLookupResultDto, BatteryCapacityOptionDto } from './battery-capacity-lookup.dto';

// Thinking models count reasoning tokens against maxOutputTokens, and the grounded answer lists several variants.
const MAX_OUTPUT_TOKENS = 4096;
const TIMEOUT_MS = 45_000;
const MIN_USABLE_KWH = 5;
const MAX_USABLE_KWH = 250;
const MAX_SOURCES = 5;

const PROMPT = `You are a vehicle data researcher. Use Google Search to find the traction (high-voltage) battery capacity of the vehicle below.
List every battery variant that exists for that exact make/model (and for the given model year when it is known), with:
- "usable_kwh": the usable / net capacity in kWh
- "gross_kwh": the gross / nominal capacity in kWh, or null if unknown
- "years": the model-year range of that variant, e.g. "2013-2016", or null
- "label": a short human label of the variant, e.g. "i3 60 Ah" or "Model 3 Long Range"
- "matches_request": true if this variant was sold in the requested model year (and matches the requested variant text, if any); false otherwise. If no year was requested use false for all variants unless there is only one variant.
For plug-in hybrids and range extenders use the traction battery, never the 12 V battery or the fuel tank.
If the model year is missing or ambiguous (a model got a bigger battery mid-life, e.g. BMW i3 2016 had both the 60 Ah and the 94 Ah battery), include ALL plausible variants and set matches_request to true for each one that could apply.
Never invent numbers: if you cannot find reliable data, return an empty list.
Reply with STRICT JSON only, no markdown, no commentary, in exactly this shape:
{"options":[{"label":string,"usable_kwh":number,"gross_kwh":number|null,"years":string|null,"matches_request":boolean}]}`;

/** Thrown when the AI call itself fails or times out (mapped to 503 BATTERY_LOOKUP_UNAVAILABLE by the controller). */
export class BatteryLookupUnavailableError extends Error {
    constructor() {
        super('Battery capacity lookup is temporarily unavailable.');
        this.name = 'BatteryLookupUnavailableError';
    }
}

/**
 * Looks up a vehicle's usable battery capacity online (Gemini + Google Search grounding).
 * Missing GEMINI_API_KEY = feature unavailable (same stance as CategorySuggestionService: never a startup failure).
 */
@Injectable()
export class BatteryCapacityLookupService {
    private readonly logger = new Logger(BatteryCapacityLookupService.name);
    private readonly client: GoogleGenAI | null;
    private readonly model: string;

    constructor(
        private readonly config: ConfigService,
        private readonly aiUsage: AiUsageService,
    ) {
        const apiKey = this.config.get<string>('GEMINI_API_KEY');
        this.model = this.config.get<string>('GEMINI_MODEL') || 'gemini-3.6-flash';
        this.client = apiKey ? new GoogleGenAI({ apiKey }) : null;
        if (!this.client) {
            this.logger.warn('GEMINI_API_KEY is not set — battery capacity lookup is disabled.');
        }
    }

    async lookup(req: BatteryCapacityLookupRequestDto, userId: number | null = null): Promise<BatteryCapacityLookupResultDto> {
        const empty: BatteryCapacityLookupResultDto = { options: [], confident: false, sources: [] };
        if (!this.client) throw new BatteryLookupUnavailableError();
        const client = this.client;

        const ctx = getRequestSessionContext();
        const orgId = ctx?.type === 'business' ? ctx.orgId : null;
        const request = [
            `Make: ${req.make.trim()}`,
            `Model: ${req.model.trim()}`,
            `Model year: ${req.year ?? '(unknown)'}`,
            `Variant / trim: ${req.variant?.trim() || '(unknown)'}`,
        ].join('\n');

        let response;
        try {
            response = await this.aiUsage.run(
                { feature: 'battery_lookup', userId, orgId, provider: 'gemini', model: this.model },
                async () => {
                    const res = await client.models.generateContent({
                        model: this.model,
                        contents: [{ role: 'user', parts: [{ text: `${PROMPT}\n\n${request}` }] }],
                        // responseSchema/JSON mime type is not allowed together with the search tool -> strict JSON via the prompt.
                        config: {
                            tools: [{ googleSearch: {} }],
                            temperature: 0.1,
                            maxOutputTokens: MAX_OUTPUT_TOKENS,
                            httpOptions: { timeout: TIMEOUT_MS },
                        },
                    });
                    const usage = res.usageMetadata;
                    return {
                        result: res,
                        inputTokens: usage?.promptTokenCount ?? 0,
                        outputTokens: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0),
                    };
                },
            );
        } catch (err) {
            // Quota errors (HttpException 429) must reach the client as-is.
            if (err && typeof (err as { getStatus?: unknown }).getStatus === 'function') throw err;
            this.logger.error(`Battery lookup failed: ${err instanceof Error ? err.message : String(err)}`);
            throw new BatteryLookupUnavailableError();
        }
        if (!response) return empty;

        const options = this.parseOptions(response.text ?? '');
        if (!options.length) return empty;

        const sources = this.extractSources(response);
        const matching = options.filter((o) => o.matches);
        const confident = options.length === 1 || (req.year != null && matching.length === 1);
        // With a known year, drop the variants the model flagged as not sold in that year (keep all when none is flagged).
        const shown = req.year != null && matching.length ? matching : options;
        return {
            options: shown.map(({ matches: _m, ...o }) => o),
            confident,
            sources,
        };
    }

    private parseOptions(text: string): (BatteryCapacityOptionDto & { matches: boolean })[] {
        const raw = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
        let parsed: any;
        try {
            parsed = JSON.parse(raw);
        } catch {
            const start = raw.indexOf('{');
            const end = raw.lastIndexOf('}');
            if (start < 0 || end <= start) return [];
            try {
                parsed = JSON.parse(raw.slice(start, end + 1));
            } catch {
                return [];
            }
        }
        const list: any[] = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.options) ? parsed.options : [];
        const out: (BatteryCapacityOptionDto & { matches: boolean })[] = [];
        const seen = new Set<string>();
        for (const item of list) {
            const usable = Number(item?.usable_kwh);
            if (!Number.isFinite(usable) || usable < MIN_USABLE_KWH || usable > MAX_USABLE_KWH) continue;
            const grossNum = Number(item?.gross_kwh);
            const gross = item?.gross_kwh != null && Number.isFinite(grossNum) && grossNum >= usable && grossNum <= MAX_USABLE_KWH * 1.3
                ? Math.round(grossNum * 10) / 10 : null;
            const label = typeof item?.label === 'string' ? item.label.trim().slice(0, 120) : '';
            const years = typeof item?.years === 'string' && item.years.trim() ? item.years.trim().slice(0, 40) : null;
            const usableRounded = Math.round(usable * 10) / 10;
            const key = `${usableRounded}|${gross}|${years}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ label: label || `${usableRounded} kWh`, usable_kwh: usableRounded, gross_kwh: gross, years, matches: item?.matches_request === true });
        }
        return out;
    }

    private extractSources(response: any): string[] {
        const chunks: any[] = response?.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
        const urls: string[] = [];
        for (const c of chunks) {
            const uri = c?.web?.uri;
            if (typeof uri === 'string' && /^https?:\/\//.test(uri) && !urls.includes(uri)) urls.push(uri);
            if (urls.length >= MAX_SOURCES) break;
        }
        return urls;
    }
}
