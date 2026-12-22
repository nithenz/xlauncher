/** Orders versions by their numbers, so 1.9 comes before 1.13. */
export function compareVersions(a: string, b: string): number {
  const x = a.split(/[.+-]/).map(Number);
  const y = b.split(/[.+-]/).map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** The eras of the releases, newest first, each with the version that ended it. */
const ERAS = [['Modern', '26.1'], ['Legacy', '1.13'], ['Classic', '1.9'], ['Vintage', '1.7']] as const;

/** Which era a release is from: "Classic" for 1.8.9, as that is before 1.9. The newest ones have none. */
export const releaseEra = (release: string): string | undefined => ERAS.findLast(([, end]) => compareVersions(release, end) < 0)?.[0];
