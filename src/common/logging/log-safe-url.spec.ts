import { logSafeUrl } from './log-safe-url';

describe('logSafeUrl', () => {
  it('redacts the query of geo routes (coordinates, search text)', () => {
    expect(
      logSafeUrl('/api/geo/reverse?lat=44.4268&lng=26.1025&precise=true'),
    ).toBe('/api/geo/reverse?[redacted]');
    expect(
      logSafeUrl('/api/geo/search?q=Hotel%20Central&lat=44.4&lng=26.1'),
    ).toBe('/api/geo/search?[redacted]');
    expect(logSafeUrl('/api/geo/elevation?lat=45.1&lng=24.9')).toBe(
      '/api/geo/elevation?[redacted]',
    );
    expect(logSafeUrl('/geo/reverse?lat=1&lng=2')).toBe(
      '/geo/reverse?[redacted]',
    );
  });

  it('keeps other URLs and geo URLs without a query as they are', () => {
    expect(logSafeUrl('/api/trip/car/1?x=1')).toBe('/api/trip/car/1?x=1');
    expect(logSafeUrl('/api/geography?lat=1')).toBe('/api/geography?lat=1');
    expect(logSafeUrl('/api/geo/reverse')).toBe('/api/geo/reverse');
    expect(logSafeUrl(undefined)).toBe('');
  });
});
