import { Fragment, useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type ReactNode } from 'react';
import type { CommandPart, ContentItem, ContentKind, Instance, InstancePath, LogLine, Runtime, Screenshot, World, WorldList, WorldMod, WorldSpot, WorldVisitor } from '@shared/types';
import { LOADER_NAMES, SCENES } from '@shared/types';
import { xl } from '../api';
import { bytes, day, dayInline, dayTime, javaLabel, played, titleSize } from '../format';
import { attempt, go, installing, onLog, openDialog, phaseOf, play, toast, useStore, type Tab } from '../store';
import { Select, WindowSizeSelect } from '../select';
import { Chevron, Chunk, Memory, PathLine, PlayButton, Segmented, Switch, useAdvanced, useEscape, useLoad, useShowFile } from '../ui';
import { Libraries } from './Libraries';
import { LogFind } from './LogFind';

const TABS: Tab[] = ['Details', 'Mods', 'Worlds', 'Screenshots', 'Console', 'Options'];

export function InstancePage({ instance, tab }: { instance: Instance; tab: Tab }) {
  const { id } = instance;
  const advanced = useAdvanced();
  const [paths] = useLoad(async () => (tab === 'Paths' ? xl.instancePaths(id) : undefined), [id, tab, instance.lastPlayed]);
  const [mods] = useLoad(() => xl.content(id, 'mod'), [id, tab]);
  const [worlds, reloadWorlds] = useLoad(() => xl.worlds(id), [id, tab, instance.lastPlayed]);
  const [shots] = useLoad(() => xl.screenshots(id), [id, tab, instance.lastPlayed]);
  const counts: Partial<Record<Tab, number>> = { Mods: mods?.length, Worlds: worlds?.worlds.length, Screenshots: shots?.length };
  const loader = instance.loader === 'vanilla' ? '' : ` with ${LOADER_NAMES[instance.loader]}`;
  const time = played(instance.playtime);
  useEscape(() => {
    useStore.setState({ selected: id });
    go({ page: 'library' });
  });

  return (
    <div className="column">
      <div className="hero">
        <Chunk scene={instance.scene} />
        <div className="grow">
          <h1 style={{ fontSize: titleSize(instance.name, 56) }} className="clip">{instance.name}</h1>
          <p>
            Minecraft {instance.mc}{loader}.{' '}
            {instance.lastPlayed ? `Last played ${dayInline(instance.lastPlayed)}${instance.lastWorld ? ` in ${instance.lastWorld}` : ''}.` : 'Not played yet.'}
            {time && ` ${time} in total.`}
          </p>
          {advanced && <p className="ident mono selectable">{id}</p>}
        </div>
        <div className="actions">
          <button type="button" className="btn big" onClick={() => void attempt(xl.openFolder(id))}>Open folder</button>
          <PlayButton instance={instance} compact />
        </div>
      </div>
      <div className="tabs" role="group" aria-label="Instance sections">
        {(advanced ? [...TABS, 'Libraries' as const, 'Paths' as const] : TABS).map((t) => (
          <button key={t} type="button" aria-pressed={t === tab} onClick={() => go({ page: 'instance', id, tab: t })}>
            {t}{counts[t] !== undefined && <span className="mono">{counts[t]}</span>}
          </button>
        ))}
      </div>
      {tab === 'Details' && <Details instance={instance} />}
      {tab === 'Mods' && <Content instance={instance} />}
      {tab === 'Worlds' && <Worlds instance={instance} list={worlds} reload={reloadWorlds} />}
      {tab === 'Screenshots' && <Shots id={id} shots={shots} />}
      {tab === 'Console' && <Console id={id} />}
      {tab === 'Options' && <Options instance={instance} />}
      {tab === 'Libraries' && <Libraries key={id} instance={instance} />}
      {tab === 'Paths' && <Paths id={id} paths={paths} />}
    </div>
  );
}

/**
 * Shows the first characters, the way Git shortens a commit. The button copies all of it.
 * It reads every mod, so it starts once the page is up, and nothing else there waits for it.
 */
function InstanceHash({ id, busy }: { id: string; busy: boolean }) {
  // Halfway through an install it would stand for a setup nobody has.
  const [hash] = useLoad(async () => (busy ? undefined : xl.instanceHash(id).catch(() => '')), [id, busy]);
  if (!hash) {
    const why = busy ? 'Known after the install' : hash === null ? 'Known after the first launch' : hash === '' ? "Couldn't be calculated" : 'Calculating';
    return <span className="mono">{why}</span>;
  }
  return (
    <div className="path">
      <span className="grow mono selectable" title="The same for every instance with this Minecraft version, loader, mods, resource packs and shaders">{hash.slice(0, 7)}</span>
      <button type="button" className="quiet tiny" aria-label="Copy hash" onClick={() => void attempt(xl.copyText(hash).then(() => toast('Hash copied.')))}>Copy</button>
    </div>
  );
}

function Details({ instance }: { instance: Instance }) {
  const { id } = instance;
  const advanced = useAdvanced();
  const busy = useStore((s) => !!installing(s.jobs, id));
  const [runtimes] = useLoad<Runtime[]>(() => xl.runtimes(), []);
  const [size] = useLoad(() => xl.instanceSize(id), [id]);
  const groups: [title: string, facts: [label: string, value: ReactNode][]][] = [
    ['Setup', [
      ['ID', id],
      // The key makes it start over, so an old hash is never up while the next one is calculated.
      ['Hash', advanced && <InstanceHash key={[id, instance.loaderVersion, busy].join()} id={id} busy={busy} />],
      ['Minecraft', instance.mc],
      ['Loader', [LOADER_NAMES[instance.loader], instance.loaderVersion].filter(Boolean).join(' ')],
      ['Runtime', javaLabel(instance, runtimes)],
      ['Memory', `${instance.ram} GB`],
      ['Modpack', instance.pack?.title],
    ]],
    ['Activity', [
      ['Last played', instance.lastPlayed ? dayTime(instance.lastPlayed) : 'Not yet'],
      ['Last world', instance.lastWorld],
      ['Play time', played(instance.playtime) || (instance.lastPlayed ? 'Under a minute' : 'None')],
      ['Created', day(instance.created)],
      ['Size', size === undefined ? 'Measuring' : bytes(size)],
    ]],
  ];
  return (
    <main className="grow scroll">
      <div className="options info">
        {groups.map(([title, facts]) => (
          <section key={title}>
            <h2>{title}</h2>
            <dl className="facts">
              {facts.map(([label, value]) => value && <Fragment key={label}><dt>{label}</dt><dd className={typeof value === 'string' ? 'mono selectable' : 'selectable'}>{value}</dd></Fragment>)}
            </dl>
          </section>
        ))}
      </div>
    </main>
  );
}

const KINDS: { value: ContentKind; label: string; one: string }[] = [
  { value: 'mod', label: 'Mods', one: 'mod' },
  { value: 'resourcepack', label: 'Resource packs', one: 'resource pack' },
  { value: 'shader', label: 'Shaders', one: 'shader pack' },
];

function Content({ instance }: { instance: Instance }) {
  const { id } = instance;
  const [kind, setKind] = useState<ContentKind>('mod');
  const [items, setItems] = useState<ContentItem[]>();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string[]>([]);
  const { label, one } = KINDS.find((k) => k.value === kind)!;
  const noLoader = kind === 'mod' && instance.loader === 'vanilla';

  useEffect(() => {
    let live = true;
    setItems(undefined);
    void (async () => {
      const local = await attempt(xl.content(id, kind));
      if (live) setItems(local ?? []);
      // Being offline only means there is no word about updates.
      const checked = local?.length ? await xl.checkUpdates(id, kind).catch(() => undefined) : undefined;
      if (live && checked) setItems(checked);
    })();
    return () => void (live = false);
  }, [id, kind]);

  const reload = async () => setItems((await xl.checkUpdates(id, kind).catch(() => undefined)) ?? (await attempt(xl.content(id, kind))) ?? []);
  const shown = (items ?? []).filter((i) => `${i.name} ${i.about} ${i.file}`.toLowerCase().includes(query.trim().toLowerCase()));
  const updates = (items ?? []).filter((i) => i.update);
  const update = async (files: string[]) => {
    setBusy(files);
    await attempt(xl.updateContent(id, kind, files));
    await reload();
    setBusy([]);
  };
  const flip = async (item: ContentItem, on: boolean) => {
    const set = (enabled: boolean) => setItems((list) => list?.map((i) => (i.file === item.file ? { ...i, enabled } : i)));
    set(on);
    await xl.toggleContent(id, kind, item.file, on).catch((e: unknown) => {
      set(!on);
      toast(e instanceof Error ? e.message : String(e), true);
    });
  };

  return (
    <main className="column">
      <div className="tools">
        <Segmented label="Kind" value={kind} options={KINDS} onChange={setKind} />
        {items?.length ? (
          <>
            <label htmlFor="mod-q" className="sr">Filter {label.toLowerCase()}</label>
            <input id="mod-q" className="line-input" placeholder={`Filter ${label.toLowerCase()}`} value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
          </>
        ) : <div className="grow" />}
        {updates.length > 0 && (
          <button type="button" className="btn get" disabled={busy.length > 0} onClick={() => void update(updates.map((u) => u.file))}>
            {busy.length ? 'Updating' : `Update ${updates.length} ${updates.length === 1 ? one : `${one}s`}`}
          </button>
        )}
        <button type="button" className="btn" disabled={noLoader} onClick={() => void attempt(xl.addLocalContent(id, kind)).then((n) => (n ? reload() : undefined))}>From a file</button>
        <button type="button" className="btn pri" disabled={noLoader} onClick={() => go({ page: 'discover', target: id, kind })}>Add {label.toLowerCase()}</button>
      </div>
      <div className="grow scroll pad">
        {shown.length > 0 && (
          <table className="table">
            <thead>
              <tr>
                <th scope="col" style={{ width: '26%' }}>{label.replace(/s$/, '')}</th>
                <th scope="col">Does</th>
                <th scope="col" style={{ width: '25%' }}>Version</th>
                <th scope="col" style={{ width: 100 }}>Source</th>
                <th scope="col" style={{ width: 84 }}><span className="sr">Remove</span></th>
                <th scope="col" style={{ width: 48 }} className="end">On</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((i) => (
                <tr key={i.file} className={i.enabled ? '' : 'off'}>
                  <th scope="row" className="clip" title={i.file}>{i.name}</th>
                  <td className="clip" title={i.about}>{i.about}</td>
                  <td className="mono">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span className="clip" title={i.version}>{i.version || '—'}</span>
                      {i.update && (
                        <button type="button" className="btn tiny get" style={{ flex: '0 1 auto', minWidth: 0 }} disabled={busy.length > 0} title={i.update.version} onClick={() => void update([i.file])}>
                          <span className="clip">Get {i.update.version}</span>
                        </button>
                      )}
                    </div>
                  </td>
                  <td>{i.source}</td>
                  <td>
                    <button type="button" className="quiet tiny danger" aria-label={`Remove ${i.name}`}
                      onClick={() => void attempt(xl.removeContent(id, kind, i.file)).then((gone) => gone && setItems((list) => list?.filter((x) => x.file !== i.file)))}>
                      Remove
                    </button>
                  </td>
                  <td className="end"><Switch on={i.enabled} label={i.name} onChange={(on) => void flip(i, on)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {items && !shown.length && (
          <p className="note">
            {items.length ? `Nothing here matches that. Add ${label.toLowerCase()} searches Modrinth.`
              : noLoader ? 'Vanilla Minecraft has no mod loader. Make an instance with Fabric, Forge or NeoForge to use mods.'
              : `No ${one}s yet. Add some from Modrinth or from a file.`}
          </p>
        )}
      </div>
    </main>
  );
}

function Worlds({ instance, list, reload }: { instance: Instance; list?: WorldList; reload: () => void }) {
  const advanced = useAdvanced();
  const all = [...(list?.worlds ?? []), ...(list?.servers ?? [])];
  return (
    <main className={`grow scroll pad ${advanced ? 'open-worlds' : ''}`}>
      {all.map((w) => <WorldRow key={`${w.kind}-${w.id}`} instance={instance} world={w} quickPlay={!!list?.quickPlay} reload={reload} />)}
      {list && !all.length && <p className="note">No worlds yet. The ones you create in the game show up here.</p>}
    </main>
  );
}

function WorldRow({ instance, world: w, quickPlay, reload }: { instance: Instance; world: World; quickPlay: boolean; reload: () => void }) {
  const running = useStore((s) => phaseOf(s.sessions[instance.id]) !== 'idle');
  const [open, setOpen] = useState(false);
  const details = useId();
  const server = w.kind === 'Server';
  // A server keeps its world to itself, so there is nothing to open.
  const opens = useAdvanced() && !server;
  const shown = opens && open;
  return (
    <>
      <section className="world">
        <div className="grow">
          {opens && (
            <button type="button" className="opener" aria-label={`Details of ${w.name}`} aria-expanded={open} aria-controls={shown ? details : undefined} onClick={() => setOpen(!open)}>
              <Chevron />
            </button>
          )}
          <h2 className="clip">{w.name}</h2>
          <p>
            {server ? `Server at ${w.id}.` : (
              <>
                {w.kind}. {w.lastPlayed ? `Last played ${dayInline(w.lastPlayed)}. ` : ''}
                {w.lastBackup ? `Backed up ${dayInline(w.lastBackup)}.` : <span className="warn">No backup yet.</span>}
              </>
            )}
          </p>
        </div>
        <div className="actions">
          {!server && (
            <button type="button" className="btn tall" disabled={running} title={running ? 'Close the game first, so the copy is complete' : undefined}
              onClick={() => void attempt(xl.backupWorld(instance.id, w.id)).then((path) => {
                if (!path) return;
                toast(`${w.name} is backed up.`);
                reload();
              })}>Back up</button>
          )}
          {(quickPlay || server) && (
            <button type="button" className="btn pri tall" disabled={running} onClick={() => play(instance.id, server ? { server: w.id } : { world: w.id })}>
              {server ? 'Join server' : 'Play world'}
            </button>
          )}
        </div>
      </section>
      {shown && <div id={details} className="details world-details"><WorldFacts instance={instance} world={w} /></div>}
    </>
  );
}

const PLACES: Record<string, string> = { 'minecraft:overworld': 'the Overworld', 'minecraft:the_nether': 'the Nether', 'minecraft:the_end': 'the End' };
const spotLabel = (s: WorldSpot) => `${s.x}, ${s.y}, ${s.z} in ${PLACES[s.dimension] ?? s.dimension}`;
const brandLabel = (brand: string) => (LOADER_NAMES as Record<string, string | undefined>)[brand] ?? brand;

const LOOKUPS = 50;

/** Who has been in a world. Finding a name can take a moment, and until then the UUID is there. */
function Visitors({ id, world, players }: { id: string; world: string; players: WorldVisitor[] }) {
  const unknown = players.filter((p) => !p.name).map((p) => p.id).slice(0, LOOKUPS);
  const [names] = useLoad<Record<string, string>>(async () => (unknown.length ? xl.playerNames(id, world, unknown) : {}), [id, world, unknown.join()]);
  return (
    <div className="many">
      {players.length > 5 && `${players.length} in total: `}
      {players.map((p, i) => {
        const time = played(p.played ?? 0);
        return <Fragment key={p.id}>{i > 0 && ', '}<span title={p.id}>{p.name ?? names?.[p.id] ?? p.id}{time && ` (${time})`}</span></Fragment>;
      })}
    </div>
  );
}

/** Copied the way it is shown, with a line for each mod. */
function WorldMods({ mods }: { mods: WorldMod[] }) {
  const text = mods.map((m) => [m.id, m.version].filter(Boolean).join(' ')).join('\n');
  return (
    <>
      <div className="between">
        <span>{mods.length} {mods.some((m) => m.version) ? 'in the last session' : 'known by what they added'}</span>
        <button type="button" className="quiet tiny" aria-label="Copy mods" onClick={() => void attempt(xl.copyText(text).then(() => toast('Mods copied.')))}>Copy</button>
      </div>
      <ul className="many lines">
        {mods.map((m) => <li key={m.id}>{m.id}{m.version && <> <span className="dim">{m.version}</span></>}</li>)}
      </ul>
    </>
  );
}

/** Reads the save only once this is on screen, and again after the world was played. */
function WorldFacts({ instance, world: w }: { instance: Instance; world: World }) {
  const when = [instance.id, w.id, w.lastPlayed];
  const [more] = useLoad(() => xl.worldDetails(instance.id, w.id), when);
  // A big world takes a moment to measure. The rest doesn't wait for it.
  const [size] = useLoad(() => xl.worldSize(instance.id, w.id), when);
  const [chunks] = useLoad(() => xl.worldChunks(instance.id, w.id), when);
  if (!more) return null;
  const { seed, player, mods } = more;
  const time = player?.played ?? more.age;
  const columns: [label: string, value: ReactNode][][] = [
    [
      ['Seed', seed && (
        <div className="path">
          <span className="grow mono selectable">{seed}</span>
          <button type="button" className="quiet tiny" aria-label="Copy seed" onClick={() => void attempt(xl.copyText(seed).then(() => toast('Seed copied.')))}>Copy</button>
        </div>
      )],
      ['Minecraft', more.version],
      ['Played with', more.brands.map(brandLabel).join(', ')],
      ['Difficulty', more.difficulty && `${more.difficulty[0]!.toUpperCase()}${more.difficulty.slice(1)}${more.locked ? ', locked' : ''}`],
      ['Cheats', more.cheats === undefined ? '' : more.cheats ? 'On' : 'Off'],
      ['Size on disk', size === undefined ? 'Measuring' : bytes(size)],
    ],
    [
      ['Spawn', more.spawn && spotLabel(more.spawn)],
      ['Player at', player?.position && spotLabel(player.position)],
      ['Level', player?.level?.toString()],
      ['Deaths', player?.deaths?.toString()],
      ['Play time', time === undefined ? '' : played(time) || 'Under a minute'],
      ['Saved chunks', !chunks ? 'Counting' : chunks.length > 0 && (
        <div className="many">{chunks.map((c) => `${c.count.toLocaleString('en-GB')} in ${PLACES[c.dimension] ?? c.dimension}`).join(', ')}</div>
      )],
    ],
    [
      ['Players', more.players.length > 0 && <Visitors id={instance.id} world={w.id} players={more.players} />],
      ['Mods', mods.length > 0 && <WorldMods mods={mods} />],
      ['Datapacks', more.packs.length > 0 && <div className="many">{more.packs.join(', ')}</div>],
      ['Folder', <PathLine name="World folder" path={more.path} short open={{ label: 'Open', run: () => xl.showWorld(instance.id, w.id) }} />],
    ],
  ];
  return (
    <>
      {!more.readable && <p className="warn">Its level.dat is damaged, so most details are missing. Minecraft usually keeps an older copy next to it, named level.dat_old.</p>}
      {columns.map((facts, i) => (
        <dl key={i} className="facts">
          {facts.map(([label, value]) => value && <Fragment key={label}><dt>{label}</dt><dd className="selectable">{value}</dd></Fragment>)}
        </dl>
      ))}
    </>
  );
}

const Shots = ({ id, shots }: { id: string; shots?: Screenshot[] }) => (
  <main className="grow scroll">
    {shots?.length ? (
      <div className="shots">
        {shots.map((s) => (
          <button key={s.file} type="button" onClick={() => void attempt(xl.openScreenshot(id, s.file))}>
            <img src={s.url} alt="" loading="lazy" /><span>{day(s.taken)}</span>
          </button>
        ))}
      </div>
    ) : shots && <div className="pad"><p className="note">No screenshots yet. Press F2 in the game to take one.</p></div>}
  </main>
);

/** The command that started the game. On screen it has a line for each parameter and short names for folders. It is copied as one line, in full. */
function CommandLine({ command }: { command: CommandPart[][] }) {
  const [open, setOpen] = useState(false);
  const text = useId();
  const full = command.map((line) => line.map((part) => (typeof part === 'string' ? part : part.path ?? part.name)).join('')).join(' ');
  const copySelected = (e: ClipboardEvent) => {
    const selected = String(getSelection()).trim().replaceAll('\n', ' ');
    if (!selected) return;
    const folders = new Map(command.flat().flatMap((part) => (typeof part === 'string' ? [] : [[part.name, part.path]])));
    // A double click selects a name without its $.
    e.clipboardData.setData('text/plain', selected.replace(/\$?(\w+)/g, (word, name) => folders.get(`$${name}`) ?? word));
    e.preventDefault();
  };
  return (
    <div className="command">
      <div>
        <button type="button" className="opener" aria-expanded={open} aria-controls={open ? text : undefined} onClick={() => setOpen(!open)}>
          <Chevron />
          Command
        </button>
        <button type="button" className="quiet tiny" aria-label="Copy command" onClick={() => void attempt(xl.copyText(full).then(() => toast('Command copied.')))}>Copy</button>
      </div>
      {open && (
        <code id={text} className="mono selectable" tabIndex={0} onCopy={copySelected}>
          {command.map((line, i) => (
            <span key={i}>
              {line.map((part, j) => (typeof part === 'string' ? part : <var key={j} title={part.path ?? 'Your sign-in token. It is never shown or copied.'}>{part.name}</var>))}
            </span>
          ))}
        </code>
      )}
    </div>
  );
}

type Level = 'All' | 'Warnings' | 'Errors';
/** The lines under an exception that say where it came from. */
const TRACE = /^\s*(at |\.\.\. \d+ more)/;

function Console({ id }: { id: string }) {
  const [lines, setLines] = useState<LogLine[]>();
  const [level, setLevel] = useState<Level>('All');
  const advanced = useAdvanced();
  const session = useStore((s) => s.sessions[id]);
  const box = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  /** Keeps up with new lines only while the end of the log is in view. */
  const follow = () => {
    const el = box.current;
    if (el) pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  useEffect(() => {
    let live = true;
    const load = () => void attempt(xl.log(id)).then((l) => live && l && setLines(l));
    load();
    // New lines come in batches. The first batch can overlap with what was just loaded, so reload then.
    let first = true;
    const off = onLog((from, more) => {
      if (from !== id) return;
      if (first) {
        first = false;
        load();
      } else setLines((old) => [...(old ?? []), ...more].slice(-5000));
    });
    return () => {
      live = false;
      off();
    };
  }, [id, session?.startedAt]);

  const shown = useMemo(
    () => (lines ?? []).filter((l) => level === 'All' || l.level === 'ERROR' || (level === 'Warnings' && l.level === 'WARN')),
    [lines, level],
  );
  // A message and the stack trace under it count once.
  const count = useMemo(() => {
    const starts = (lines ?? []).filter((l, i, all) => l.time || l.text.startsWith('[') || (!TRACE.test(l.text) && all[i - 1]?.level !== l.level));
    return { WARN: starts.filter((l) => l.level === 'WARN').length, ERROR: starts.filter((l) => l.level === 'ERROR').length };
  }, [lines]);
  useEffect(() => {
    if (pinned.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [shown]);
  // The end of the log also stays in view when the log gets shorter, as it does below an open command.
  useEffect(() => {
    const el = box.current!;
    const resized = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
    });
    resized.observe(el);
    return () => resized.disconnect();
  }, []);

  const status =
    session?.phase === 'running' ? 'The game is running.'
    : session?.phase === 'launching' ? `${session.title}, ${session.pct}%`
    : session?.error ? session.error
    : session ? 'Last session closed normally.'
    : lines?.length ? 'From the last session.' : '';

  return (
    <main className="column">
      <div className="tools">
        <Segmented label="Log level" value={level} onChange={setLevel} options={[
          { value: 'All', label: 'All' }, { value: 'Warnings', label: 'Warnings', count: count.WARN, tone: 'warn' }, { value: 'Errors', label: 'Errors', count: count.ERROR, tone: 'bad' },
        ]} />
        <LogFind log={box} lines={shown} filter={level} onJump={() => void (pinned.current = false)} onClose={follow}>
          <p className={`grow clip ${session?.phase === 'running' ? 'good' : session?.error ? 'bad' : 'mid'}`} style={{ paddingLeft: 8 }} title={status}>{status}</p>
        </LogFind>
        <button type="button" className="btn" onClick={() => void attempt(xl.openFolder(id, 'logs'))}>Open logs</button>
        <button type="button" className="btn" disabled={!shown.length} onClick={() => void attempt(xl.copyText(shown.map((l) => `${l.time} ${l.level} ${l.text}`.trim()).join('\n'))).then(() => toast('Log copied.'))}>Copy log</button>
      </div>
      {advanced && session?.command && <CommandLine command={session.command} />}
      <div className="log selectable" ref={box} tabIndex={0} role="log" aria-label="Game log" onScroll={follow}>
        {shown.map((l, i) => (
          <div key={i} className={TRACE.test(l.text) ? `${l.level} trace` : l.level}><span>{l.time}</span><span>{l.time && l.level}</span><span>{l.text}</span></div>
        ))}
        {lines && !shown.length && (
          <div><span /><span /><span>{level === 'All' ? 'Nothing yet. The log starts when you press Play.' : `No ${level.toLowerCase()} in this session.`}</span></div>
        )}
      </div>
    </main>
  );
}

const Field = ({ id, label, children }: { id: string; label: string; children: ReactNode }) => (
  <div className="stack"><label htmlFor={id}>{label}</label>{children}</div>
);

function Options({ instance }: { instance: Instance }) {
  const { id } = instance;
  const advanced = useAdvanced();
  const [runtimes] = useLoad<Runtime[]>(() => xl.runtimes(), []);
  const [size] = useLoad(() => xl.instanceSize(id), [id]);
  const [name, setName] = useState(instance.name);
  const [jvm, setJvm] = useState(instance.jvmArgs);
  const [game, setGame] = useState(instance.gameArgs);
  const save = (patch: Parameters<typeof xl.updateInstance>[1]) => void attempt(xl.updateInstance(id, patch));
  const showFile = useShowFile();
  const forking = useStore((s) => s.forking);
  const exportPack = async () => {
    const path = await attempt(xl.exportPack(id));
    if (path) toast(`Exported to ${path}`, false, { label: showFile, run: () => xl.showExport(path) });
  };

  return (
    <main className="grow scroll">
      <div className="options">
        <div>
          <Field id="opt-name" label="Name">
            <input id="opt-name" className="field" value={name} maxLength={60} onChange={(e) => setName(e.target.value)}
              onBlur={() => (name.trim() ? name !== instance.name && save({ name }) : setName(instance.name))}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
          </Field>
          <Memory id="opt-ram" label="Memory" value={instance.ram} onChange={(ram) => save({ ram })} />
          <Field id="opt-java" label="Java runtime">
            <Select id="opt-java" value={instance.java} onChange={(java) => save({ java })} find="Java runtimes" choices={[
              { value: 'auto', label: instance.javaMajor ? `Java ${instance.javaMajor}, picked for this version` : 'Picked for this version' },
              ...(runtimes ?? []).filter((r) => !r.found || advanced || r.id === instance.java)
                .map((r) => ({ value: r.id, label: `Java ${r.major} (${r.build}, ${r.managed ? 'XLauncher' : r.found ? 'external' : 'yours'})` })),
            ]} />
          </Field>
          <Field id="opt-size" label="Game window">
            <WindowSizeSelect id="opt-size" value={instance.window} inherit onChange={(window) => save({ window })} />
          </Field>
        </div>
        <div>
          <Field id="opt-jvm" label="JVM arguments">
            <textarea id="opt-jvm" className="field" rows={3} spellCheck={false} placeholder="Leave empty for Minecraft's own settings" value={jvm}
              onChange={(e) => setJvm(e.target.value)} onBlur={() => jvm !== instance.jvmArgs && save({ jvmArgs: jvm })} />
          </Field>
          {/* A detail, unless it changes how this instance starts. */}
          {(advanced || instance.gameArgs) && (
            <Field id="opt-game" label="Game arguments">
              <textarea id="opt-game" className="field" rows={3} spellCheck={false} placeholder="Options for Minecraft itself, such as --fullscreen" value={game}
                onChange={(e) => setGame(e.target.value)} onBlur={() => game !== instance.gameArgs && save({ gameArgs: game })} />
            </Field>
          )}
          <div className="stack">
            <span className="label" id="opt-look">World look</span>
            <div className="looks" role="group" aria-labelledby="opt-look">
              {SCENES.map((s) => (
                <button key={s} type="button" aria-label={LOOKS[s]} aria-pressed={s === instance.scene} onClick={() => save({ scene: s })}><Chunk scene={s} /></button>
              ))}
            </div>
          </div>
          <div className="ruled">
            <p className="grow">{size === undefined ? 'Measuring its size.' : `Takes ${bytes(size)} on disk, not counting files shared between instances.`}</p>
            <div className="actions">
              <button type="button" className="btn" disabled={!!forking} onClick={() => openDialog({ fork: id })}>{forking === id ? 'Forking' : 'Fork'}</button>
              <button type="button" className="btn" onClick={() => void exportPack()}>Export as .mrpack</button>
            </div>
          </div>
          <div className="ruled">
            <p className="grow">Deleting removes the mods, worlds and screenshots in this instance.</p>
            <button type="button" className="btn danger" onClick={() => void attempt(xl.deleteInstance(id)).then((gone) => gone && go({ page: 'library' }))}>Delete instance</button>
          </div>
        </div>
      </div>
    </main>
  );
}

const Paths = ({ id, paths }: { id: string; paths?: InstancePath[] }) => (
  <main className="grow scroll pad paths">
    {paths && [false, true].map((shared) => (
      <table key={String(shared)} className="table">
        <thead><tr>
          <th scope="col" style={{ width: 200 }}>{shared ? 'Shared by instances' : 'This instance'}</th><th scope="col">Path</th>
        </tr></thead>
        <tbody>
          {paths.filter((p) => p.shared === shared).map((p) => (
            <tr key={p.id} className={p.exists ? '' : 'off'}>
              <th scope="row">{p.label}</th>
              <td><PathLine name={p.label} path={p.path} missing={!p.exists} open={{ label: p.kind === 'folder' ? 'Open' : 'Show', run: () => xl.showInstancePath(id, p.id) }} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    ))}
  </main>
);

export const LOOKS: Record<(typeof SCENES)[number], string> = {
  cherry: 'Cherry grove', meadow: 'Meadow', snow: 'Snowy pines', mesa: 'Canyon workshop', sky: 'Sky islands', ocean: 'Lighthouse',
  desert: 'Pyramid', nether: 'Nether portal', end: 'End pillars', retro: 'Stone tower', mush: 'Giant mushrooms', city: 'City blocks',
  geode: 'Amethyst geode', jungle: 'Jungle temple',
};
