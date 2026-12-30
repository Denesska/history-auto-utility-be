import {
  compareVersions,
  decideUpdate,
  isOlder,
  ReleaseConfig,
} from './app-version.util';

const release = (over: Partial<ReleaseConfig> = {}): ReleaseConfig => ({
  latest_version: '0.7.0',
  latest_build: null,
  min_version: null,
  min_build: null,
  ...over,
});

describe('app version comparison', () => {
  it.each([
    ['0.6.4', '0.6.5', -1],
    ['0.10.0', '0.9.3', 1],
    ['1.0', '1.0.0', 0],
    ['0.6.4-pilot', '0.6.4', 0],
  ])('compares %s with %s', (a, b, expected) =>
    expect(compareVersions(a, b)).toBe(expected),
  );

  it('prefers the build number when both sides have one', () => {
    expect(
      isOlder({ version: '9.0.0', build: 3 }, { version: '0.6.4', build: 4 }),
    ).toBe(true);
    expect(
      isOlder({ version: '0.1.0', build: 5 }, { version: '0.6.4', build: 5 }),
    ).toBe(false);
  });

  it('falls back to the version name when a build is unknown', () => {
    expect(isOlder({ version: '0.5.1' }, { version: '0.6.4', build: 4 })).toBe(
      true,
    );
  });

  it('never treats the unknown as older', () => {
    expect(isOlder({ version: '0.5.1' }, { version: null, build: 9 })).toBe(
      false,
    );
    expect(isOlder({}, { version: '1.0.0', build: 9 })).toBe(false);
  });
});

describe('update decision', () => {
  it('says nothing without a configured release', () => {
    expect(decideUpdate({ version: '0.1.0', build: 1 }, null)).toBe(
      'up-to-date',
    );
  });

  it('separates available from required', () => {
    const r = release({ latest_build: 10, min_build: 8 });
    expect(decideUpdate({ version: '0.6.0', build: 7 }, r)).toBe('required');
    expect(decideUpdate({ version: '0.6.0', build: 8 }, r)).toBe('available');
    expect(decideUpdate({ version: '0.7.0', build: 10 }, r)).toBe('up-to-date');
    expect(decideUpdate({ version: '0.8.0', build: 11 }, r)).toBe('up-to-date');
  });

  it('blocks by version name when that is the configured minimum', () => {
    expect(
      decideUpdate({ version: '0.5.1' }, release({ min_version: '0.6.0' })),
    ).toBe('required');
  });
});
