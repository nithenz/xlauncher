import { useEffect, useMemo, useRef, useState } from 'react';
import type { Loader, McVersion, Scene, VersionInfo } from '@shared/types';
import { LOADER_NAMES, LOADERS, SCENES } from '@shared/types';
import { compareVersions, releaseEra } from '@shared/versions';
import { message, xl } from '../api';
import type { Choice } from '../filter';
import { day } from '../format';
import { Select } from '../select';
import { attempt, goBack, importPack, saveSettings, showInstance, useStore } from '../store';
import { ArrowIcon, Chunk, Key, Memory, Segmented, useEscape, worldColor } from '../ui';
import { LOOKS } from './Instance';

const NAMES: Record<Scene, string> = {
  cherry: 'Petal Creek', meadow: 'Quiet Valley', snow: 'Northlight', mesa: 'Red Canyon', sky: 'Skyblock Zero', ocean: 'Saltwind',
  desert: 'Dunewalk', nether: 'Ember Deep', end: 'Pale End', retro: 'Old Faithful', mush: 'Sporeline', city: 'Night Shift',
  geode: 'Hollow Amethyst', jungle: 'Green Idol',
};
/** Versions people still build on, offered next to the newest one. */
const CLASSICS = ['1.21.11', '1.21.1', '1.20.1', '1.12.2'];

export function NewInstance() {
  const ram = useStore((s) => s.settings.ram);
  const starred = useStore((s) => s.settings.starredVersions);
  const [scene, setScene] = useState<Scene>('cherry');
  const [name, setName] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  const [versions, setVersions] = useState<McVersion[]>();
  const [problem, setProblem] = useState('');
  const [mc, setMc] = useState('');
  const [loader, setLoader] = useState<Loader>('vanilla');
  const [info, setInfo] = useState<VersionInfo>();
  const [memory, setMemory] = useState(ram);
  const [busy, setBusy] = useState(false);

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

  // Typing replaces the suggested name. The search gives the focus back when it closes, which an autoFocus would come before.
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  useEscape(() => {
    if (!busy) goBack();
  });

  useEffect(() => {
    if (!mc) return;
    let live = true;
    setInfo(undefined);
    xl.versionInfo(mc).then((i) => {
      if (!live) return;
      setInfo(i);
      setLoader((l) => (i.loaders[l] ? l : 'vanilla'));
    }, (e: unknown) => live && setProblem(message(e)));
    return () => void (live = false);
  }, [mc]);

  const quick = useMemo(() => {
    const latest = versions?.find((v) => v.type === 'release')?.id;
    return [...new Set([latest, ...CLASSICS])].filter((id): id is string => !!versions?.some((v) => v.id === id));
  }, [versions]);
  const every = useMemo<Choice[]>(() => {
    const kind = (group: string, ...types: McVersion['type'][]) => (versions ?? []).filter((v) => types.includes(v.type))
      .map((v) => ({ value: v.id, label: v.id, note: day(Date.parse(v.released)), group }));
    // By number, as an update for an old version can come out after a new one.
    const releases = kind('Releases', 'release').sort((a, b) => compareVersions(b.value, a.value));
    return [...releases.map((r) => ({ ...r, part: releaseEra(r.value) })), ...kind('Snapshots', 'snapshot'), ...kind('Beta and alpha', 'old_beta', 'old_alpha')];
  }, [versions]);
  const title = name ?? NAMES[scene];
  const create = async () => {
    setBusy(true);
    const made = await attempt(xl.createInstance({ name: title, scene, mc, loader, ram: memory }));
    setBusy(false);
    if (made) showInstance(made.id);
  };

  return (
    <main className="page in-world" style={worldColor(scene)}>
      <div className="half new-art">
        <Chunk key={scene} scene={scene} className="rise" />
        <div className="looks" role="group" aria-label="World look">
          {SCENES.map((s) => (
            <button key={s} type="button" aria-label={LOOKS[s]} aria-pressed={s === scene} onClick={() => setScene(s)}><Chunk scene={s} /></button>
          ))}
        </div>
      </div>
      <form className="new-form scroll" onSubmit={(e) => {
        e.preventDefault();
        if (mc && !busy) void create();
      }}>
        <header className="between">
          <h1>New instance</h1>
          <button type="button" className="btn small" disabled={busy} onClick={goBack}>Cancel <Key of="Esc" alone /></button>
        </header>
        <div className="stack">
          <label htmlFor="ni-name">Name</label>
          <input
            id="ni-name" ref={field} className="name-input" value={title} maxLength={60} onChange={(e) => setName(e.target.value)} autoComplete="off"
            // Enter may still be held down from opening this page, which should not create the instance.
            onKeyDown={(e) => e.key === 'Enter' && e.repeat && e.preventDefault()}
          />
        </div>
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
        <div className="stack">
          <span className="label">Mod loader</span>
          <Segmented
            label="Mod loader" className="tall" value={loader} onChange={setLoader}
            options={LOADERS.map((l) => ({ value: l, label: LOADER_NAMES[l], disabled: !!info && !info.loaders[l] }))}
          />
          <p>
            {info
              ? `Runs on Java ${info.javaMajor}, which ${info.javaInstalled ? 'is already installed' : 'is downloaded the first time you play'}.${info.loadersUnknown ? " Some mod loaders couldn't be checked, so they are turned off here." : ''}`
              : problem && versions ? problem : 'Checking what this version needs.'}
          </p>
        </div>
        <Memory id="ni-ram" label="Memory" value={memory} onChange={setMemory} />
        <footer>
          <button type="submit" className="btn pri" disabled={!mc || busy}>Create instance<ArrowIcon size={20} /></button>
          <button type="button" className="btn" onClick={() => void importPack()}>Import a modpack</button>
        </footer>
      </form>
    </main>
  );
}
