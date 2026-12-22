import { useEffect, useRef, useState } from 'react';
import type { Loader, Scene, ServerPack } from '@shared/types';
import { LOADER_NAMES, SCENES, SERVER_LOADERS } from '@shared/types';
import { xl } from '../api';
import type { Choice } from '../filter';
import { Select } from '../select';
import { attempt, goBack, showServer, useStore } from '../store';
import { ArrowIcon, Chunk, Key, Memory, Segmented, useEscape, worldColor } from '../ui';
import { LOOKS } from './Instance';
import { useVersions, VersionField } from './VersionField';

/** Mojang has no server to download for the versions before this one. */
const FIRST = '1.2.5';
const EULA = 'https://aka.ms/MinecraftEULA';
const NEW_WORLD = 'new';

/** The worlds that were made with a version, in any instance. */
function useWorlds(mc: string): Choice[] {
  const instances = useStore((s) => s.instances);
  const [worlds, setWorlds] = useState<Choice[]>([]);
  const from = instances.filter((i) => i.mc === mc);
  const key = from.map((i) => i.id).join();
  useEffect(() => {
    let live = true;
    setWorlds([]);
    void Promise.all(from.map(async (i) => {
      const list = await xl.worlds(i.id).catch(() => undefined);
      return (list?.worlds ?? []).map((w) => ({ value: JSON.stringify([i.id, w.id]), label: w.name, note: i.name }));
    })).then((all) => live && setWorlds(all.flat()));
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return worlds;
}

export function NewServer() {
  const ram = useStore((s) => s.settings.ram);
  const [scene, setScene] = useState<Scene>('city');
  const [name, setName] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  const picked = useVersions();
  const { versions, problem, mc, setMc, info } = picked;
  const [loader, setLoader] = useState<Loader>('vanilla');
  const [pack, setPack] = useState<ServerPack>();
  const [world, setWorld] = useState(NEW_WORLD);
  const [memory, setMemory] = useState(ram);
  const [eula, setEula] = useState(false);
  const [busy, setBusy] = useState(false);
  const worlds = useWorlds(mc);

  // Typing replaces the suggested name, as in New instance.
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
  // A world from another version isn't in the list any more.
  useEffect(() => setWorld(NEW_WORLD), [mc]);

  const title = name ?? pack?.name.slice(0, 60) ?? 'Our server';
  const choosePack = async () => {
    const found = await attempt(xl.pickServerPack());
    if (!found) return;
    setPack(found);
    if (found.mc) setMc(found.mc);
    if (found.loader) setLoader(found.loader);
  };
  const create = async () => {
    setBusy(true);
    const [instanceId, id] = world === NEW_WORLD ? [] : (JSON.parse(world) as [string, string]);
    const made = await attempt(xl.createServer({
      name: title, scene, mc, loader, ram: memory, eula,
      pack: pack?.path,
      // The pack's build belongs to the pack's version. With another one picked, the recommended build is the best guess.
      loaderVersion: pack?.mc === mc && pack.loader === loader ? pack.loaderVersion : undefined,
      world: instanceId && id ? { instanceId, world: id } : undefined,
    }));
    setBusy(false);
    if (made) showServer(made.id);
  };

  return (
    <main className="page in-world" style={worldColor(scene)}>
      <div className="half new-art">
        <Chunk key={scene} scene={scene} className="rise" />
        <div className="looks" role="group" aria-label="Server look">
          {SCENES.map((s) => (
            <button key={s} type="button" aria-label={LOOKS[s]} aria-pressed={s === scene} onClick={() => setScene(s)}><Chunk scene={s} /></button>
          ))}
        </div>
      </div>
      <form className="new-form scroll" onSubmit={(e) => {
        e.preventDefault();
        if (mc && eula && !busy) void create();
      }}>
        <header className="between">
          <h1>New server</h1>
          <button type="button" className="btn small" disabled={busy} onClick={goBack}>Cancel <Key of="Esc" alone /></button>
        </header>
        <div className="stack">
          <label htmlFor="ns-name">Name</label>
          <input id="ns-name" ref={field} className="name-input" value={title} maxLength={60} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        </div>
        {pack && (
          <div className="stack">
            <span className="label">Server pack</span>
            <div className="pack-file">
              <div className="grow">
                <b className="clip" title={pack.path}>{pack.name}</b>
                <p>
                  {pack.mc && pack.loader ? `Made for Minecraft ${pack.mc}${pack.loader === 'vanilla' ? '' : ` with ${LOADER_NAMES[pack.loader]}`}.`
                    : "It doesn't say everything it runs on. Pick the version and loader that its page lists."}
                </p>
              </div>
              <button type="button" className="quiet tiny" disabled={busy} onClick={() => setPack(undefined)}>Remove</button>
            </div>
          </div>
        )}
        <VersionField {...picked} since={FIRST} />
        <div className="stack">
          <span className="label">Mod loader</span>
          <Segmented
            label="Mod loader" className="tall" value={loader} onChange={setLoader}
            options={SERVER_LOADERS.map((l) => ({ value: l, label: LOADER_NAMES[l], disabled: !!info && !info.loaders[l] }))}
          />
          <p>
            {problem && versions ? problem
              : loader === 'vanilla' ? 'Everyone who joins needs this Minecraft version.'
              : `Everyone who joins needs this version with ${LOADER_NAMES[loader]} and the same mods.`}
          </p>
        </div>
        {worlds.length > 0 && (
          <div className="stack">
            <label htmlFor="ns-world">World</label>
            <Select id="ns-world" value={world} onChange={setWorld} find="worlds" choices={[{ value: NEW_WORLD, label: 'A new world' }, ...worlds]} />
            {world !== NEW_WORLD && <p>The server gets a copy, so the original stays as it is.</p>}
          </div>
        )}
        <Memory id="ns-ram" label="Memory, on top of what your own game uses" value={memory} onChange={setMemory} />
        <div className="actions" style={{ alignItems: 'center' }}>
          <button type="button" role="checkbox" aria-checked={eula} className="check" style={{ width: 'auto' }} onClick={() => setEula(!eula)}><span />I agree to the Minecraft EULA</button>
          <button type="button" className="link" onClick={() => void attempt(xl.openExternal(EULA))}>Read it</button>
        </div>
        <footer>
          <button type="submit" className="btn pri" disabled={!mc || !eula || busy}>{busy ? 'Creating server' : 'Create server'}<ArrowIcon size={20} /></button>
          <button type="button" className="btn" disabled={busy} onClick={() => void choosePack()}>Use a server pack</button>
        </footer>
      </form>
    </main>
  );
}
