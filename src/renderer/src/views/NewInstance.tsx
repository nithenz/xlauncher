import { useEffect, useMemo, useState } from 'react';
import type { Loader, McVersion, Scene, VersionInfo } from '@shared/types';
import { LOADER_NAMES, LOADERS, SCENES } from '@shared/types';
import { message, xl } from '../api';
import { attempt, goBack, importPack, showWorld, useStore } from '../store';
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
  const [scene, setScene] = useState<Scene>('cherry');
  const [name, setName] = useState<string>();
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
  const groups: [string, McVersion[]][] = [
    ['Releases', versions?.filter((v) => v.type === 'release') ?? []],
    ['Snapshots', versions?.filter((v) => v.type === 'snapshot') ?? []],
    ['Beta and alpha', versions?.filter((v) => v.type.startsWith('old')) ?? []],
  ];
  const title = name ?? NAMES[scene];
  const create = async () => {
    setBusy(true);
    const made = await attempt(xl.createInstance({ name: title, scene, mc, loader, ram: memory }));
    setBusy(false);
    if (made) showWorld(made.id);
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
          <input id="ni-name" className="name-input" value={title} maxLength={60} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        </div>
        <div className="stack">
          <span className="label">Minecraft version</span>
          {problem && !versions ? (
            <div className="pair"><p>{problem}</p><button type="button" className="btn" onClick={load}>Try again</button></div>
          ) : (
            <>
              <Segmented label="Minecraft version" className="tall mono" value={mc} options={quick.map((v) => ({ value: v, label: v }))} onChange={setMc} />
              <select aria-label="Every version" className="field" value={quick.includes(mc) ? '' : mc} onChange={(e) => e.target.value && setMc(e.target.value)}>
                <option value="">Another version</option>
                {groups.map(([label, list]) => (
                  <optgroup key={label} label={label}>{list.map((v) => <option key={v.id} value={v.id}>{v.id}</option>)}</optgroup>
                ))}
              </select>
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
