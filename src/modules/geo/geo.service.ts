import { Injectable, Logger } from '@nestjs/common';
import { currencyForCountry } from './country-currency';
import { ReverseGeocodeResponseDto } from './dto/reverse-geocode-response.dto';
import { ElevationResponseDto } from './dto/elevation.dto';
import { PlaceResultDto, SearchPlacesResponseDto } from './dto/search-places.dto';

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/reverse';
const USER_AGENT = 'HAU-App/1.0 (contact via denhau.ro)';
const FETCH_TIMEOUT_MS = 5000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 5000;
/** Nominatim usage policy: max 1 request/second. */
const MIN_INTERVAL_MS = 1000;
const ELEVATION_URL = 'https://api.open-meteo.com/v1/elevation';
const ELEVATION_TIMEOUT_MS = 4000;
const ELEVATION_CACHE_MAX = 2000;
const PHOTON_URL = 'https://photon.komoot.io/api/';
/** Light global throttle for Photon (~3 req/s). */
const PHOTON_MIN_INTERVAL_MS = 340;
/** Languages Photon can localise names into; anything else (ro, ru, ...) omits lang so local names come back. */
const PHOTON_LANGS = ['en', 'de', 'fr', 'it'];

const EMPTY: ReverseGeocodeResponseDto = {
    location_name: null,
    city: null,
    region: null,
    country: null,
    country_code: null,
    currency: null,
    name: null,
    label: null,
};

@Injectable()
export class GeoService {
    private readonly logger = new Logger(GeoService.name);
    private readonly cache = new Map<string, { value: ReverseGeocodeResponseDto; expiresAt: number }>();
    /** Tail of the outgoing-call queue; every call chains onto it. */
    private queue: Promise<unknown> = Promise.resolve();
    private lastCallAt = 0;
    private readonly searchCache = new Map<string, { value: PlaceResultDto[]; expiresAt: number }>();
    private photonQueue: Promise<unknown> = Promise.resolve();
    private photonLastCallAt = 0;
    /** Elevation cache keyed by coords rounded to 3 decimals (~100 m); re-inserted on hit so it behaves as an LRU. */
    private readonly elevationCache = new Map<string, number>();

    async elevation(lat: number, lng: number): Promise<ElevationResponseDto> {
        const key = `${lat.toFixed(3)}|${lng.toFixed(3)}`;
        const cached = this.elevationCache.get(key);
        if (cached !== undefined) {
            this.elevationCache.delete(key);
            this.elevationCache.set(key, cached);
            return { elevation_m: cached, source: 'dem' };
        }
        try {
            const res = await fetch(`${ELEVATION_URL}?latitude=${lat.toFixed(5)}&longitude=${lng.toFixed(5)}`, {
                headers: { 'User-Agent': USER_AGENT },
                signal: AbortSignal.timeout(ELEVATION_TIMEOUT_MS),
            });
            if (!res.ok) {
                this.logger.warn(`Elevation lookup failed: HTTP ${res.status}`);
                return { elevation_m: null, source: 'dem' };
            }
            const data: any = await res.json();
            const value = data?.elevation?.[0];
            if (typeof value !== 'number' || !Number.isFinite(value)) return { elevation_m: null, source: 'dem' };
            if (this.elevationCache.size >= ELEVATION_CACHE_MAX) {
                const oldest = this.elevationCache.keys().next().value;
                if (oldest !== undefined) this.elevationCache.delete(oldest);
            }
            this.elevationCache.set(key, value);
            return { elevation_m: value, source: 'dem' };
        } catch (err) {
            this.logger.warn(`Elevation lookup error: ${(err as Error).message}`);
            return { elevation_m: null, source: 'dem' };
        }
    }

    async search(q: string, lat?: number, lng?: number, langHeader?: string): Promise<SearchPlacesResponseDto> {
        const query = q.trim().replace(/\s+/g, ' ');
        if (query.length < 2 || query.length > 120) return { results: [] };
        const lang = this.photonLang(langHeader);
        const hasBias = lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng);
        const bLat = hasBias ? Math.round(lat! * 10) / 10 : null;
        const bLng = hasBias ? Math.round(lng! * 10) / 10 : null;
        const key = `${query.toLowerCase()}|${bLat ?? ''}|${bLng ?? ''}|${lang ?? ''}`;

        const hit = this.searchCache.get(key);
        if (hit && hit.expiresAt > Date.now()) return { results: hit.value.map((r) => ({ ...r })) };

        const results = await this.throttledPhoton(() => this.fetchSearch(query, hasBias ? lat! : null, hasBias ? lng! : null, lang));
        if (!results) return { results: [] };

        if (this.searchCache.size >= CACHE_MAX_ENTRIES) {
            const oldest = this.searchCache.keys().next().value;
            if (oldest !== undefined) this.searchCache.delete(oldest);
        }
        this.searchCache.set(key, { value: results, expiresAt: Date.now() + CACHE_TTL_MS });
        return { results: results.map((r) => ({ ...r })) };
    }

    /** Photon language param: only en/de/fr/it are supported; null = omit (local names). */
    private photonLang(header?: string): string | null {
        const first = header?.split(',')[0]?.split(';')[0]?.trim().split('-')[0]?.toLowerCase();
        return first && PHOTON_LANGS.includes(first) ? first : null;
    }

    private throttledPhoton<T>(task: () => Promise<T>): Promise<T> {
        const run = this.photonQueue.then(async () => {
            const wait = this.photonLastCallAt + PHOTON_MIN_INTERVAL_MS - Date.now();
            if (wait > 0) await new Promise((r) => setTimeout(r, wait));
            this.photonLastCallAt = Date.now();
            return task();
        });
        this.photonQueue = run.catch(() => undefined);
        return run;
    }

    private async fetchSearch(q: string, lat: number | null, lng: number | null, lang: string | null): Promise<PlaceResultDto[] | null> {
        try {
            let url = `${PHOTON_URL}?q=${encodeURIComponent(q)}&limit=8`;
            if (lang) url += `&lang=${lang}`;
            if (lat != null && lng != null) url += `&lat=${lat}&lon=${lng}`;
            const res = await fetch(url, {
                headers: { 'User-Agent': USER_AGENT },
                signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            });
            if (!res.ok) {
                this.logger.warn(`Photon search failed: HTTP ${res.status}`);
                return null;
            }
            const data: any = await res.json();
            const out: PlaceResultDto[] = [];
            for (const f of data?.features ?? []) {
                const coords = f?.geometry?.coordinates;
                const p = f?.properties ?? {};
                if (!Array.isArray(coords) || typeof coords[0] !== 'number' || typeof coords[1] !== 'number') continue;
                const city: string | null = p.city ?? p.town ?? p.village ?? p.locality ?? p.district ?? p.county ?? null;
                const country: string | null = p.country ?? null;
                const countryCode: string | null = p.countrycode ? String(p.countrycode).toUpperCase() : null;
                const street = [p.street, p.housenumber].filter(Boolean).join(' ');
                const name: string = p.name ?? street ?? city ?? country ?? '';
                const parts: string[] = [];
                for (const part of [p.name, street, city, country]) {
                    if (part && !parts.includes(part)) parts.push(part);
                }
                const label = parts.join(', ');
                if (!name && !label) continue;
                out.push({
                    id: `${p.osm_type ?? ''}${p.osm_id ?? ''}` || `${coords[1]},${coords[0]}`,
                    name: name || label,
                    label: label || name,
                    kind: p.osm_value ?? null,
                    lat: coords[1],
                    lng: coords[0],
                    city,
                    country,
                    country_code: countryCode,
                    currency: currencyForCountry(countryCode),
                });
            }
            return out;
        } catch (err) {
            this.logger.warn(`Photon search error: ${(err as Error).message}`);
            return null;
        }
    }

    async reverse(lat: number, lng: number, acceptLanguage?: string, precise = false): Promise<ReverseGeocodeResponseDto> {
        // Default: ~1 km precision (privacy + better cache hit rate). Precise = user dropped a pin.
        const rLat = precise ? lat : Math.round(lat * 100) / 100;
        const rLng = precise ? lng : Math.round(lng * 100) / 100;
        const lang = this.pickLanguage(acceptLanguage);
        const key = precise
            ? `p|${rLat.toFixed(5)}|${rLng.toFixed(5)}|${lang}`
            : `${rLat.toFixed(2)}|${rLng.toFixed(2)}|${lang}`;

        const hit = this.cache.get(key);
        if (hit && hit.expiresAt > Date.now()) return { ...hit.value };

        const value = await this.throttled(() => this.fetchPlace(rLat, rLng, lang, precise));
        if (!value) return { ...EMPTY };

        if (this.cache.size >= CACHE_MAX_ENTRIES) {
            // Map keeps insertion order: drop the oldest entry.
            const oldest = this.cache.keys().next().value;
            if (oldest !== undefined) this.cache.delete(oldest);
        }
        this.cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
        return { ...value };
    }

    /** First language tag of the Accept-Language header, or 'en'. Kept as the full header-safe tag. */
    private pickLanguage(header?: string): string {
        const first = header?.split(',')[0]?.split(';')[0]?.trim();
        return first && /^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/.test(first) ? first : 'en';
    }

    private throttled<T>(task: () => Promise<T>): Promise<T> {
        const run = this.queue.then(async () => {
            const wait = this.lastCallAt + MIN_INTERVAL_MS - Date.now();
            if (wait > 0) await new Promise((r) => setTimeout(r, wait));
            this.lastCallAt = Date.now();
            return task();
        });
        this.queue = run.catch(() => undefined);
        return run;
    }

    private async fetchPlace(lat: number, lng: number, lang: string, precise = false): Promise<ReverseGeocodeResponseDto | null> {
        try {
            const url =
                `${NOMINATIM_URL}?format=jsonv2&lat=${lat}&lon=${lng}&zoom=${precise ? 18 : 10}&addressdetails=1` +
                `&accept-language=${encodeURIComponent(lang)}`;
            const res = await fetch(url, {
                headers: { 'User-Agent': USER_AGENT, 'Accept-Language': lang },
                signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            });
            if (!res.ok) {
                this.logger.warn(`Nominatim reverse failed: HTTP ${res.status}`);
                return null;
            }
            const data: any = await res.json();
            const a = data?.address;
            if (!a) return null;

            const city: string | null = a.city ?? a.town ?? a.village ?? a.municipality ?? a.hamlet ?? a.county ?? null;
            const region: string | null = a.state ?? a.region ?? a.county ?? null;
            const country: string | null = a.country ?? null;
            const countryCode: string | null = a.country_code ? String(a.country_code).toUpperCase() : null;
            const location = [city, country].filter(Boolean).join(', ');

            return {
                location_name: location || null,
                city,
                region,
                country,
                country_code: countryCode,
                currency: currencyForCountry(countryCode),
                name: (precise ? data.name || null : null) ?? null,
                label: data.display_name ?? null,
            };
        } catch (err) {
            this.logger.warn(`Nominatim reverse error: ${(err as Error).message}`);
            return null;
        }
    }
}
