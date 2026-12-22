import { useEffect, useMemo, useState } from 'react';
import type { McVersion, VersionInfo } from '@shared/types';
import { compareVersions, releaseEra } from '@shared/versions';
import { message, xl } from '../api';
import type { Choice } from '../filter';
import { day } from '../format';
import { Select } from '../select';
import { saveSettings, useStore } from '../store';
import { Segmented } from '../ui';

/** Versions people still build on, offered next to the newest one. */
const CLASSICS = ['1.21.11', '1.21.1', '1.20.1', '1.12.2'];

/** Everything a form needs to pick a Minecraft version: the list, the picked one and what that one can run on. */
export function useVersions() {
  const [versions, setVersions] = useState<McVersion[]>();
  const [problem, setProblem] = useState('');
  const [mc, setMc] = useState('');
  const [info, setInfo] = useState<VersionInfo>();

  const load = () => {
    setProblem('');
    xl.versions().then(
      (list) => {
        setVersions(list);
        setMc((old) => old || (list.find((v) => v.type === 'release')?.id ?? ''));
      },
      (e: unknown) => setProblem(message(e)),
    );
  };
  useEffect(load, []);

  useEffect(() => {
    if (!mc) return;
    let live = true;
    setInfo(undefined);
    xl.versionInfo(mc).then((i) => live && setInfo(i), (e: unknown) => live && setProblem(message(e)));
    return () => void (live = false);
  }, [mc]);

  return { versions, problem, load, mc, setMc, info };
}

/** Picks a version: a few common ones as buttons, and every one in a list. */
export function VersionField({ versions, problem, load, mc, setMc, since }: ReturnType<typeof useVersions> & {
  /** Leaves out releases before this one, and everything that isn't a release. */
  since?: string;
}) {
  const starred = useStore((s) => s.settings.starredVersions);
  const quick = useMemo(() => {
    const latest = versions?.find((v) => v.type === 'release')?.id;
    return [...new Set([latest, ...CLASSICS])].filter((id): id is string => !!versions?.some((v) => v.id === id));
  }, [versions]);
  const every = useMemo<Choice[]>(() => {
    const kind = (group: string, ...types: McVersion['type'][]) => (versions ?? []).filter((v) => types.includes(v.type))
      .map((v) => ({ value: v.id, label: v.id, note: day(Date.parse(v.released)), group }));
    // By number, as an update for an old version can come out after a new one.
    const releases = kind('Releases', 'release').sort((a, b) => compareVersions(b.value, a.value)).map((r) => ({ ...r, part: releaseEra(r.value) }));
    if (since) return releases.filter((r) => compareVersions(r.value, since) >= 0);
    return [...releases, ...kind('Snapshots', 'snapshot'), ...kind('Beta and alpha', 'old_beta', 'old_alpha')];
  }, [versions, since]);

  return (
    <div className="stack">
      <span className="label">Minecraft version</span>
      {problem && !versions ? (
        <div className="pair"><p>{problem}</p><button type="button" className="btn" onClick={load}>Try again</button></div>
      ) : (
        <>
          <Segmented label="Minecraft version" className="tall mono" value={mc} options={quick.map((v) => ({ value: v, label: v }))} onChange={setMc} />
          <Select
            label="Every version" value={mc} choices={every} onChange={setMc} find="versions" first="Releases" hint={mc ? undefined : 'Loading versions'}
            starred={starred} onStar={(v, on) => saveSettings({ starredVersions: on ? [...starred, v] : starred.filter((s) => s !== v) })}
          />
        </>
      )}
    </div>
  );
}
