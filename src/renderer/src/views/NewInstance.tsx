import { useEffect, useRef, useState } from 'react';
import type { Loader, Scene } from '@shared/types';
import { LOADER_NAMES, LOADERS, SCENES } from '@shared/types';
import { xl } from '../api';
import { attempt, goBack, importPack, showInstance, useStore } from '../store';
import { ArrowIcon, Chunk, Key, Memory, Segmented, useEscape, worldColor } from '../ui';
import { LOOKS } from './Instance';
import { useVersions, VersionField } from './VersionField';

const NAMES: Record<Scene, string> = {
  cherry: 'Petal Creek', meadow: 'Quiet Valley', snow: 'Northlight', mesa: 'Red Canyon', sky: 'Skyblock Zero', ocean: 'Saltwind',
  desert: 'Dunewalk', nether: 'Ember Deep', end: 'Pale End', retro: 'Old Faithful', mush: 'Sporeline', city: 'Night Shift',
  geode: 'Hollow Amethyst', jungle: 'Green Idol',
};

export function NewInstance() {
  const ram = useStore((s) => s.settings.ram);
  const [scene, setScene] = useState<Scene>('cherry');
  const [name, setName] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  const picked = useVersions();
  const { versions, problem, mc, info } = picked;
  const [loader, setLoader] = useState<Loader>('vanilla');
  const [memory, setMemory] = useState(ram);
  const [busy, setBusy] = useState(false);

  // Typing replaces the suggested name. The search gives the focus back when it closes, which an autoFocus would come before.
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  useEscape(() => {
    if (!busy) goBack();
  });

  useEffect(() => {
    if (info) setLoader((l) => (info.loaders[l] ? l : 'vanilla'));
  }, [info]);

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
        <VersionField {...picked} />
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
