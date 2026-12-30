/**
 * Pure rules deciding whether two expense entries (trip expenses / Istoric records) are the same purchase
 * logged twice. No I/O: the caller has already restricted candidates to the same trip/car, category/type and
 * a different author, and converted both amounts to one currency.
 *
 *   NONE   : different UTC day, amount differs by more than 1%, or any field present on both sides conflicts.
 *   SURE   : no conflict and at least one corroborating field present on both sides -> merged automatically.
 *   UNSURE : no conflict, nothing corroborates (information missing) -> the user is asked.
 *
 * Per field (only when present on BOTH sides, otherwise it says nothing):
 *   liters / kWh : within 1% (or 0.2) corroborates, anything wider conflicts
 *   time of day  : <= 30 min corroborates, > 60 min conflicts (both times known)
 *   mileage      : <= 50 km apart corroborates, further conflicts
 *   location     : coordinates <= 1 km corroborates, > 5 km conflicts; without coordinates the names decide
 *                  (one contains the other = corroborates, otherwise conflicts)
 */
export interface DupFacts {
  /** In a currency both sides share (the caller converts to RON when the currencies differ). */
  amount: number;
  at: Date;
  /** false = only the date is known. */
  timeKnown: boolean;
  liters: number | null;
  kwh: number | null;
  mileage: number | null;
  lat: number | null;
  lng: number | null;
  place: string | null;
}

export type DupVerdict = 'sure' | 'unsure' | 'none';
export interface DupClassification {
  verdict: DupVerdict;
  /** Lower = closer; only meaningful when verdict is not 'none'. */
  score: number;
}

export const AMOUNT_TOLERANCE = 0.01;
const QUANTITY_MIN_ABS = 0.2;
const TIME_SURE_MS = 30 * 60 * 1000;
const TIME_CONFLICT_MS = 60 * 60 * 1000;
const MILEAGE_TOLERANCE_KM = 50;
const LOCATION_SURE_KM = 1;
const LOCATION_CONFLICT_KM = 5;
const NONE: DupClassification = { verdict: 'none', score: Infinity };

type FieldResult = 'match' | 'conflict' | 'neutral';

export function classifyDuplicate(a: DupFacts, b: DupFacts): DupClassification {
  if (utcDay(a.at) !== utcDay(b.at)) return NONE;
  const amountDiff = relativeDiff(a.amount, b.amount);
  if (amountDiff > AMOUNT_TOLERANCE) return NONE;

  const results: FieldResult[] = [
    quantity(a.liters, b.liters),
    quantity(a.kwh, b.kwh),
    mileage(a.mileage, b.mileage),
    location(a, b),
  ];
  let minutes = 0;
  if (a.timeKnown && b.timeKnown) {
    const diff = Math.abs(a.at.getTime() - b.at.getTime());
    minutes = diff / 60000;
    results.push(
      diff > TIME_CONFLICT_MS
        ? 'conflict'
        : diff <= TIME_SURE_MS
          ? 'match'
          : 'neutral',
    );
  }
  if (results.includes('conflict')) return NONE;
  const matches = results.filter((r) => r === 'match').length;
  return {
    verdict: matches > 0 ? 'sure' : 'unsure',
    score: amountDiff / AMOUNT_TOLERANCE + minutes / 60 - matches,
  };
}

/** The closest candidate: the only SURE one; otherwise (several SURE, or only UNSURE) the closest one, as 'unsure'. */
export function chooseCandidate<T extends DupClassification>(
  candidates: T[],
): (T & { verdict: 'sure' | 'unsure' }) | null {
  const live = candidates.filter((c) => c.verdict !== 'none');
  if (!live.length) return null;
  const sure = live.filter((c) => c.verdict === 'sure');
  if (sure.length === 1) return sure[0] as T & { verdict: 'sure' };
  const closest = [...live].sort((x, y) => x.score - y.score)[0];
  return { ...closest, verdict: 'unsure' };
}

function quantity(x: number | null, y: number | null): FieldResult {
  if (x == null || y == null) return 'neutral';
  return Math.abs(x - y) <=
    Math.max(QUANTITY_MIN_ABS, AMOUNT_TOLERANCE * Math.max(x, y))
    ? 'match'
    : 'conflict';
}

function mileage(x: number | null, y: number | null): FieldResult {
  if (x == null || y == null) return 'neutral';
  return Math.abs(x - y) <= MILEAGE_TOLERANCE_KM ? 'match' : 'conflict';
}

function location(a: DupFacts, b: DupFacts): FieldResult {
  if (a.lat != null && a.lng != null && b.lat != null && b.lng != null) {
    const km = haversineKm(a.lat, a.lng, b.lat, b.lng);
    return km <= LOCATION_SURE_KM
      ? 'match'
      : km > LOCATION_CONFLICT_KM
        ? 'conflict'
        : 'neutral';
  }
  const x = normalizePlace(a.place);
  const y = normalizePlace(b.place);
  if (!x || !y) return 'neutral';
  return x.includes(y) || y.includes(x) ? 'match' : 'conflict';
}

function normalizePlace(s: string | null): string {
  return (s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) *
      Math.cos(rad(lat2)) *
      Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

function relativeDiff(a: number, b: number): number {
  const max = Math.max(a, b);
  return max > 0 ? Math.abs(a - b) / max : 1;
}

function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Only-if-empty text helpers shared by the merge patches. */
export function isBlank(s: string | null | undefined): boolean {
  return !s || !s.trim();
}

/** Both notes kept (newline-separated) unless one is empty or they are the same. */
export function mergeNotes(
  target: string | null | undefined,
  incoming: string | null | undefined,
): string {
  const t = target?.trim() ?? '';
  const i = incoming?.trim() ?? '';
  if (!i || t === i) return target ?? '';
  return t ? `${target}\n${i}` : i;
}
