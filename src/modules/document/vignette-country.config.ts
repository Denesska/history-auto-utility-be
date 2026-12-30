/**
 * Vignette (ROV) validity periods per country. Server-side mirror of the frontend's
 * `shared/config/vignette-country.config.ts` (same keys, same expiry rule) — keep them in step.
 */
export interface VignetteDuration {
  /** Stable id, also the suffix of the frontend's i18n key. */
  key: string;
  days?: number;
  months?: number;
  years?: number;
}

const D = (days: number): VignetteDuration => ({ key: `days${days}`, days });
const M = (months: number): VignetteDuration => ({
  key: `months${months}`,
  months,
});
const Y1: VignetteDuration = { key: 'year1', years: 1 };

/** Home vignette (RO): the documents form keeps its plain 1-year default; the other periods are for trip expenses. */
export const HOME_VIGNETTE_COUNTRY = 'RO';

export const VIGNETTE_DURATIONS: Readonly<
  Record<string, readonly VignetteDuration[]>
> = {
  RO: [D(1), D(7), D(30), D(90), Y1],
  HU: [D(1), D(10), M(1), Y1],
  AT: [D(1), D(10), M(2), Y1],
  BG: [{ key: 'weekend', days: 3 }, D(7), M(1), M(3), Y1],
  CZ: [D(1), D(10), D(30), Y1],
  SK: [D(1), D(10), D(30), Y1],
  SI: [D(7), M(1), M(6), Y1],
  CH: [Y1],
  MD: [D(7), D(15), D(30), D(90), D(180), Y1],
};

export const VIGNETTE_DURATION_KEYS: readonly string[] = [
  ...new Set(
    Object.values(VIGNETTE_DURATIONS)
      .flat()
      .map((d) => d.key),
  ),
];

export function vignetteDuration(
  country: string,
  key: string,
): VignetteDuration | undefined {
  return VIGNETTE_DURATIONS[country]?.find((d) => d.key === key);
}

/** Inclusive end date (UTC midnight) of a vignette starting on `start` (a day) and lasting `duration`. */
export function vignetteExpiryFor(
  start: Date,
  duration: VignetteDuration,
): Date {
  const d = new Date(
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()),
  );
  if (duration.days) d.setUTCDate(d.getUTCDate() + duration.days - 1);
  if (duration.months) d.setUTCMonth(d.getUTCMonth() + duration.months);
  if (duration.years) d.setUTCFullYear(d.getUTCFullYear() + duration.years);
  return d;
}
