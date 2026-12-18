/**
 * Routes whose query string is personal data that must never reach the logs: `geo/*` carries GPS
 * coordinates (`lat`, `lng`) and place-search text (`q`). The privacy policy promises logs without them.
 */
const QUERY_REDACTED_PATHS: RegExp[] = [/^(?:\/api)?\/geo(?:\/|$)/];

/** The request URL as it may be written to a log: the query of a redacted route is replaced by `?[redacted]`. */
export function logSafeUrl(url: string | undefined | null): string {
  const value = url ?? '';
  const q = value.indexOf('?');
  if (q < 0) return value;
  const path = value.slice(0, q);
  return QUERY_REDACTED_PATHS.some((re) => re.test(path))
    ? `${path}?[redacted]`
    : value;
}
