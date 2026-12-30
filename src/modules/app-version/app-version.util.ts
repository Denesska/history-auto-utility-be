export type NativePlatform = 'android' | 'ios';
export const NATIVE_PLATFORMS: readonly NativePlatform[] = ['android', 'ios'];

export type UpdateStatus = 'up-to-date' | 'available' | 'required';

export interface VersionRef {
  version?: string | null;
  build?: number | null;
}

export interface ReleaseConfig {
  latest_version: string;
  latest_build: number | null;
  min_version: string | null;
  min_build: number | null;
}

/** Numeric, part by part ("0.10.0" > "0.9.3"); a suffix like "-pilot" is ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) =>
    v
      .split(/[-+]/)[0]
      .split('.')
      .map((p) => Number.parseInt(p, 10) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}

/**
 * The store build number decides when both sides have one (it is what the store orders releases
 * by); otherwise the version name. Anything unknown is never considered older.
 */
export function isOlder(installed: VersionRef, target: VersionRef): boolean {
  if (installed.build != null && target.build != null)
    return installed.build < target.build;
  if (installed.version && target.version)
    return compareVersions(installed.version, target.version) < 0;
  return false;
}

export function decideUpdate(
  installed: VersionRef,
  release: ReleaseConfig | null,
): UpdateStatus {
  if (!release) return 'up-to-date';
  if (
    isOlder(installed, {
      version: release.min_version,
      build: release.min_build,
    })
  )
    return 'required';
  if (
    isOlder(installed, {
      version: release.latest_version,
      build: release.latest_build,
    })
  )
    return 'available';
  return 'up-to-date';
}
