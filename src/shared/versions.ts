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

/** The eras before the current one, newest first, each with the version that ended it. */
const ERAS = [['Modern', '26.1'], ['Legacy', '1.13'], ['Classic', '1.9'], ['Vintage', '1.7']] as const;

/** Which era a release is from: "Classic" for 1.8.9, as that is before 1.9. */
export const releaseEra = (release: string): string => ERAS.findLast(([, end]) => compareVersions(release, end) < 0)?.[0] ?? 'New';

/** The kinds of version names, in the order of the version list: "1.21.1" or "26.3-snapshot-1", "24w14a", "b1.7.3", "a1.0.4", others. */
const KINDS = [/^\d+\.\d/, /^\d+w\d/, /^b\d/, /^a\d/];
/** What comes before a release, the earliest first. */
const STAGES = ['snapshot', 'pre', 'rc'];
const natural = new Intl.Collator('en', { numeric: true });

function named(id: string) {
  const kind = KINDS.findIndex((k) => k.test(id));
  const [, number = '', stage = ''] = /^([^ -]*)[ -]?(.*)$/.exec(id.toLowerCase()) ?? [];
  return { kind: kind === -1 ? KINDS.length : kind, number, stage, step: stage ? STAGES.findIndex((s) => stage.startsWith(s)) : STAGES.length };
}

/** Orders any versions by their names, the newest first. Snapshots named after a week come after everything with a number. */
export function newestVersion(a: string, b: string): number {
  const x = named(a);
  const y = named(b);
  return x.kind - y.kind || natural.compare(y.number, x.number) || y.step - x.step || natural.compare(y.stage, x.stage);
}
