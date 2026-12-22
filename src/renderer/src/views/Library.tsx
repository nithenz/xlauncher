import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { groupInstances, sortInstances, type InstanceGroup } from '@shared/sort';
import type { Instance, Session, Settings, World as SavedWorld, WorldList } from '@shared/types';
import { LIBRARY_THEMES, LOADER_NAMES } from '@shared/types';
import { xl } from '../api';
import type { Choice } from '../filter';
import { clock, dayTime, javaLabel, played, titleSize, versionLine, wordSize } from '../format';
import { Select } from '../select';
import {
  deselect, dismissSession, go, installing, isBusy, nextInstance, openInstance, phaseOf, play, saveSettings, selectedInstance, stop, useStore, type Tab,
} from '../store';
import { knownTheme, LIBRARY_LOOKS, lightDark, lookOf } from '../themes';
import {
  ArrowIcon, Chunk, GridIcon, ListIcon, PinButton, PinIcon, PlayButton, PlayIcon, PlusIcon, Segmented, SortIcon, useEscape, useMac, worldColor,
} from '../ui';

const ViewSwitch = () => {
  const view = useStore((s) => s.settings.view);
  return (
    <Segmented
      label="View" className="small" value={view} onChange={(v) => saveSettings({ view: v })}
      options={[{ value: 'world', label: 'World', icon: <ListIcon /> }, { value: 'grid', label: 'Grid', icon: <GridIcon /> }]}
    />
  );
};

type Arrangement = `sort:${Settings['sort']}` | `group:${Settings['group']}`;
const ARRANGEMENTS: Choice<Arrangement>[] = [
  { value: 'sort:played', label: 'Last played (default)', group: 'Sort by' },
  { value: 'sort:created', label: 'Last created', group: 'Sort by' },
  { value: 'sort:opened', label: 'Last opened', group: 'Sort by' },
  { value: 'sort:version', label: 'Game version', group: 'Sort by' },
  { value: 'group:played', label: 'Played date (default)', group: 'Group by' },
  { value: 'group:loader', label: 'Modloader', group: 'Group by' },
  { value: 'group:version', label: 'Game version', group: 'Group by' },
  { value: 'group:none', label: 'No group', group: 'Group by' },
];

const midnight = () => new Date().setHours(0, 0, 0, 0);

/** When today began. The launcher can stay open for days, so this changes at midnight. */
function useToday(): number {
  const [today, setToday] = useState(midnight);
  useEffect(() => {
    const timer = setInterval(() => setToday(midnight()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return today;
}

/** The instances in the picked order and groups, for the list and the grid, and all of them in the order they are shown. */
function useArranged(): { groups: InstanceGroup[]; instances: Instance[] } {
  const instances = useStore((s) => s.instances);
  const sort = useStore((s) => s.settings.sort);
  const group = useStore((s) => s.settings.group);
  const today = useToday();
  return useMemo(() => {
    const groups = groupInstances(sortInstances(instances, sort), group, today);
    return { groups, instances: groups.flatMap((g) => g.instances) };
  }, [instances, sort, group, today]);
}

/** The buttons of the instances, in the order they are shown. */
const itemsIn = (list: RefObject<HTMLElement | null>) => [...(list.current?.querySelectorAll<HTMLElement>('[aria-pressed]') ?? [])];

/** Finds the item above or below another one. A row that doesn't reach that far gives its last one. */
function inNextRow(items: HTMLElement[], from: number, step: number): number {
  const start = items[from];
  let at = from;
  while (items[at] && items[at]!.offsetTop === start!.offsetTop) at += step;
  const row = items[at]?.offsetTop;
  return row === undefined ? at : items.findLastIndex((item) => item.offsetTop === row && item.offsetLeft <= start!.offsetLeft);
}

function openTab(id: string, tab: Tab) {
  openInstance(id);
  go({ page: 'instance', id, tab });
}

/**
 * Enter opens an instance's details, and with ⌘ or Ctrl it plays the instance. That is the one in the list with the focus,
 * or else the selected one. With none selected, ⌘ or Ctrl plays the one the overview offers. Any other button with the
 * focus keeps Enter for itself.
 */
function useEnter(list: RefObject<HTMLElement | null>, instances: Instance[], selected?: Instance) {
  const mac = useMac();
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const s = useStore.getState();
      if (e.key !== 'Enter' || e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey || s.palette || s.dialog) return;
      const focused = document.activeElement ?? document.body;
      const own = instances[itemsIn(list).indexOf(focused as HTMLElement)];
      const plays = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      const instance = own ?? selected ?? (plays ? nextInstance(s) : undefined);
      const opens = !e.metaKey && !e.ctrlKey && (!!own || focused === document.body);
      if (!instance || !(plays || opens)) return;
      e.preventDefault();
      // Holding the key down does it only once.
      if (e.repeat) return;
      if (plays) play(instance.id);
      else openTab(instance.id, 'Details');
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [list, instances, selected, mac]);
}

/**
 * The arrow keys pick another instance, unless something outside the list has the focus. Up and down go to the next row,
 * also when that is in another group. Left and right are for the grid only. With none selected, they start at the first
 * instance, or at the last one when going back.
 */
function useArrows(list: RefObject<HTMLElement | null>, instances: Instance[], selected?: Instance) {
  const sort = useStore((s) => s.settings.sort);
  const group = useStore((s) => s.settings.group);

  // Coming back to a long list, the selected instance may be further down. Opening it, pinning it or another order can move it too.
  useEffect(() => {
    list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [list, sort, group, selected?.lastOpened, selected?.pinned]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const s = useStore.getState();
      const rows = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      const step = rows ?? (s.settings.view === 'grid' ? { ArrowRight: 1, ArrowLeft: -1 }[e.key] : undefined);
      const focused = document.activeElement ?? document.body;
      const inList = !!list.current?.contains(focused);
      if (!step || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || s.palette || s.dialog || !(inList || focused === document.body)) return;
      e.preventDefault();
      const items = itemsIn(list);
      const from = instances.findIndex((i) => i.id === selected?.id);
      const at = from < 0 ? (step > 0 ? 0 : items.length - 1) : rows ? inNextRow(items, from, rows) : from + step;
      const item = items[at];
      if (!instances[at] || !item) return;
      useStore.setState({ selected: instances[at].id });
      item.scrollIntoView({ block: 'nearest' });
      if (inList) item.focus();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [list, instances, selected?.id]);
}

/** What makes a button pick an instance: a click selects it and a double click plays it. */
const picks = (instance: Instance, on: boolean) => ({
  'aria-pressed': on,
  onClick: (e: MouseEvent<HTMLElement>) => {
    // The first click can move the instance, which puts another one under the second click.
    if (e.detail > 1) return;
    openInstance(instance.id);
    // A click with the mouse leaves no focus behind, or the arrow keys would outline the instance.
    if (e.detail) e.currentTarget.blur();
  },
  onDoubleClick: () => play(useStore.getState().selected),
});

/** The heading of the list and the grid, with the button that sorts and groups both. */
function Heading() {
  const count = useStore((s) => s.instances.length);
  const sort = useStore((s) => s.settings.sort);
  const group = useStore((s) => s.settings.group);
  return (
    <>
      <h2>Instances <span className="count mono dim">{count}</span></h2>
      <Select<Arrangement>
        label="Sort and group" icon={<SortIcon />} value={[`sort:${sort}`, `group:${group}`]} choices={ARRANGEMENTS}
        onChange={(v) => {
          const [setting, by] = v.split(':');
          saveSettings({ [setting!]: by });
        }}
      />
    </>
  );
}

/** The groups under their titles. Without groups, there is only what is in them. */
const Groups = ({ groups, children }: { groups: InstanceGroup[]; children: (instances: Instance[], last: boolean) => ReactNode }) =>
  groups.map(({ title, instances }, n) => {
    const content = children(instances, n === groups.length - 1);
    return title
      ? <div key={title} role="group" aria-label={title} className="group"><h3>{title}</h3>{content}</div>
      : <Fragment key="">{content}</Fragment>;
  });

export function Library() {
  const view = useStore((s) => s.settings.view);
  const empty = useStore((s) => !s.instances.length);
  const selected = useStore(selectedInstance);
  useEscape(deselect);
  if (empty) return <Empty />;
  return view === 'grid' ? <Grid instance={selected} /> : <World instance={selected} />;
}

const Empty = () => (
  <main className="empty">
    <Chunk scene="meadow" className="float" />
    <div>
      <h1>Start your first world</h1>
      <p>An instance is its own copy of Minecraft, with its own version, mods and worlds. Make as many as you like.</p>
      <div className="actions">
        <button type="button" className="btn pri big" onClick={() => go({ page: 'new' })}>New instance<PlusIcon size={18} /></button>
        <button type="button" className="btn big" onClick={() => go({ page: 'discover' })}>Browse modpacks</button>
      </div>
    </div>
  </main>
);

function useTag(instance: Instance): { text: string; live?: 'busy' | 'good' } {
  const session = useStore((s) => s.sessions[instance.id]);
  const job = useStore((s) => installing(s.jobs, instance.id));
  if (job) return { text: job.state === 'paused' ? 'Paused' : `${job.pct}%`, live: 'busy' };
  const phase = phaseOf(session);
  if (phase === 'running') return { text: 'Running', live: 'good' };
  if (phase === 'launching') return { text: `${session!.pct}%`, live: 'busy' };
  return { text: instance.mc };
}

const Pinned = () => <span className="pinned"><PinIcon size={14} /><span className="sr">Pinned</span></span>;

function Row({ instance, on }: { instance: Instance; on: boolean }) {
  const tag = useTag(instance);
  return (
    <button type="button" className="row in-world" style={worldColor(instance.scene)} {...picks(instance, on)}>
      <Chunk scene={instance.scene} className="row-art" />
      <b className="clip">{instance.name}</b>
      {instance.pinned && <Pinned />}
      <span className={`mono ${tag.live ?? ''}`}>{tag.text}</span>
    </button>
  );
}

/** The world of an instance. It builds up from the ground while the game starts. */
function Art({ instance }: { instance: Instance }) {
  const session = useStore((s) => s.sessions[instance.id]);
  const launching = phaseOf(session) === 'launching';
  return (
    <div className="stage-art">
      <div className="rise">
        <div className={launching ? '' : 'float'} style={{ position: 'relative' }}>
          {launching && <Chunk scene={instance.scene} className="ghost" />}
          <div style={{ clipPath: launching ? `inset(${100 - session!.pct}% 0 0 0)` : undefined }}><Chunk scene={instance.scene} /></div>
        </div>
      </div>
    </div>
  );
}

const Facts = ({ instance }: { instance: Instance }) => (
  <dl className="facts">
    <dt>Minecraft</dt><dd className="mono">{instance.mc}</dd>
    <dt>Loader</dt><dd className="mono">{LOADER_NAMES[instance.loader]}</dd>
    <dt>Runtime</dt><dd className="mono">{javaLabel(instance)}</dd>
    <dt>Memory</dt><dd className="mono">{instance.ram} GB</dd>
  </dl>
);

function Actions({ instance }: { instance: Instance }) {
  const open = (tab: Tab) => () => openTab(instance.id, tab);
  return (
    <div className="stage-play">
      <div>
        <PlayButton instance={instance} />
        <PinButton instance={instance} />
      </div>
      <div>
        <button type="button" className="quiet" onClick={open('Mods')}>Mods</button>
        <button type="button" className="quiet" onClick={open('Console')}>Console</button>
        <button type="button" className="quiet" onClick={open('Options')}>Options</button>
        <button type="button" className="quiet accent" onClick={open('Details')}>See Details<ArrowIcon /></button>
      </div>
    </div>
  );
}

function Activity({ instance }: { instance: Instance }) {
  const session = useStore((s) => s.sessions[instance.id]);
  const phase = phaseOf(session);
  return (
    <section className="glass" aria-label="Activity">
      {phase === 'launching' ? <Building session={session!} />
        : phase === 'running' ? <Running instance={instance} session={session!} />
        : session?.error ? <Failed instance={instance} session={session} />
        : <Jump instance={instance} />}
    </section>
  );
}

/** The worlds of the instances that were played last, the latest first. */
function useLatestWorlds() {
  const instances = useStore((s) => s.instances);
  return useMemo(() => sortInstances(instances, 'played').slice(0, 3).map((i) => i.scene), [instances]);
}

/** The worlds of the library's theme, or else of the instances that were played last, side by side with the first in front. */
function OverviewArt() {
  const theme = useStore((s) => s.settings.libraryTheme);
  const latest = useLatestWorlds();
  return (
    // Another theme comes up from the ground like another instance does.
    <div key={theme} className="stage-art">
      <div className="rise">
        <div className="cluster float">
          {(lookOf(theme).art ?? latest).map((scene, n) => <Chunk key={n} scene={scene} />)}
        </div>
      </div>
    </div>
  );
}

/** The themes of the library to pick from. Settings has them too. */
function Themes() {
  const picked = useStore((s) => knownTheme(s.settings.libraryTheme));
  const [latest = 'meadow'] = useLatestWorlds();
  return (
    <div className="library-themes" role="group" aria-label="Library theme">
      <span aria-hidden="true">Theme</span>
      {LIBRARY_THEMES.map((id) => {
        const { name, art, color } = LIBRARY_LOOKS[id];
        return (
          <button
            key={id} type="button" className="in-world" style={color ? ({ '--world': lightDark(color) } as CSSProperties) : worldColor(latest)}
            aria-pressed={id === picked}
            onClick={(e) => {
              saveSettings({ libraryTheme: id });
              // A click with the mouse leaves no focus behind, or the arrow keys wouldn't pick an instance.
              if (e.detail) e.currentTarget.blur();
            }}
          ><Chunk scene={art?.[0] ?? latest} />{name}</button>
        );
      })}
    </div>
  );
}

/** The whole library in a few numbers, and the ways on from here. Whoever is signed in is greeted by name. */
function OverviewInfo({ size }: { size: number }) {
  const instances = useStore((s) => s.instances);
  const player = useStore((s) => s.accounts.find((a) => a.active)?.name);
  const next = useStore(nextInstance);
  const last = Math.max(...instances.map((i) => i.lastPlayed ?? 0));
  return (
    <>
      <h1 style={{ fontSize: player ? wordSize(player, size) : titleSize('Library', size) }}><span>{player ? `Hello, ${player}` : 'Library'}</span></h1>
      <dl className="facts">
        <dt>Instances</dt><dd className="mono">{instances.length}</dd>
        <dt>Played</dt><dd className="mono">{played(instances.reduce((sum, i) => sum + i.playtime, 0)) || 'Not yet'}</dd>
        <dt>Last played</dt><dd className="mono">{last ? dayTime(last) : 'Never'}</dd>
      </dl>
      <div className="stage-play">
        {next && <div><PlayButton instance={next} named /></div>}
        <div>
          <button type="button" className="quiet" onClick={() => go({ page: 'new' })}>New instance<PlusIcon /></button>
          <button type="button" className="quiet" onClick={() => go({ page: 'discover' })}>Browse modpacks<ArrowIcon /></button>
        </div>
      </div>
    </>
  );
}

/** How many instances the overview looks for worlds in, the last played first. Each one means reading its saves. */
const LOOK_IN = 6;

/** The worlds that were played last, in any instance. */
function RecentWorlds() {
  const instances = useStore((s) => s.instances);
  const recent = useMemo(() => sortInstances(instances.filter((i) => i.lastPlayed), 'played').slice(0, LOOK_IN), [instances]);
  const [found, setFound] = useState<{ id: string; list: WorldList }[]>();
  // Picking or changing an instance makes new objects, and that is no reason to read the saves again.
  const key = recent.map((i) => `${i.id} ${i.lastPlayed}`).join();
  useEffect(() => {
    let live = true;
    void Promise.all(recent.map(({ id }) => xl.worlds(id).then((list) => [{ id, list }], () => [])))
      .then((lists) => live && setFound(lists.flat()));
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const entries = (found ?? [])
    .flatMap(({ id, list }) => {
      const instance = instances.find((i) => i.id === id);
      return instance ? list.worlds.map((world) => ({ instance, world, direct: list.quickPlay })) : [];
    })
    .sort((a, b) => (b.world.lastPlayed ?? 0) - (a.world.lastPlayed ?? 0))
    .slice(0, 3);
  return (
    <section className="glass" aria-label="Recent worlds">
      {!found ? <div className="jump" aria-busy="true" /> : (
        <JumpList
          entries={entries} where={(e) => e.instance.name}
          text={entries.every((e) => e.direct) ? DIRECT : 'Older versions of Minecraft open at the title screen.'}
        />
      )}
    </section>
  );
}

function World({ instance }: { instance?: Instance }) {
  const { groups, instances } = useArranged();
  const list = useRef<HTMLDivElement>(null);
  useEnter(list, instances, instance);
  useArrows(list, instances, instance);

  return (
    <div className="page">
      <aside className="instances" aria-label="Instances">
        <header>
          <Heading />
          <button type="button" className="quiet small" onClick={() => go({ page: 'new' })}>New<PlusIcon /></button>
        </header>
        <div className="grow scroll" ref={list}>
          <Groups groups={groups}>{(some) => some.map((i) => <Row key={i.id} instance={i} on={i.id === instance?.id} />)}</Groups>
        </div>
        <footer><ViewSwitch /></footer>
      </aside>

      {instance ? (
        <main key={instance.id} className="stage">
          <Art instance={instance} />
          <div className="stage-info">
            <h1 style={{ fontSize: titleSize(instance.name, 76) }}><span>{instance.name}</span></h1>
            <Facts instance={instance} />
            <Actions instance={instance} />
          </div>
          <Activity instance={instance} />
        </main>
      ) : (
        <main key="overview" className="stage" aria-label="Overview">
          <OverviewArt />
          <div className="stage-info"><OverviewInfo size={76} /></div>
          <div className="stage-foot">
            <RecentWorlds />
            <Themes />
          </div>
        </main>
      )}
    </div>
  );
}

const DIRECT = 'Skips the title screen and loads straight into the world.';

/** A world or server to go to, and the instance it is in. */
interface Destination { instance: Instance; world: SavedWorld }

function JumpButton({ instance, world }: Destination) {
  const busy = useStore((s) => isBusy(s, instance.id));
  return (
    <button
      type="button" className="btn small get" disabled={busy} aria-label={`${world.kind === 'Server' ? 'Join' : 'Play'} ${world.name}`}
      onClick={() => play(instance.id, world.kind === 'Server' ? { server: world.id } : { world: world.id })}
    ><PlayIcon /></button>
  );
}

/** Up to three places to go to, each with where it is under its name. */
const JumpList = <D extends Destination>({ entries, text, where }: { entries: D[]; text: string; where: (entry: D) => string }) => (
  <div className="jump">
    <div>
      <h2>{entries.length ? 'Jump back in' : 'No worlds yet'}</h2>
      <p>{entries.length ? text : 'Worlds you create and servers you add show up here.'}</p>
    </div>
    {entries.map((e) => (
      <div key={`${e.instance.id}-${e.world.kind}-${e.world.id}`}>
        <div>
          <h3 className="clip">{e.world.name}</h3>
          <JumpButton instance={e.instance} world={e.world} />
        </div>
        <p>
          <span className="clip">{where(e)}</span>
          <span>{e.world.lastPlayed ? dayTime(e.world.lastPlayed) : 'Server'}</span>
        </p>
      </div>
    ))}
  </div>
);

function Jump({ instance }: { instance: Instance }) {
  const [list, setList] = useState<WorldList>();
  useEffect(() => {
    let live = true;
    xl.worlds(instance.id).then((l) => live && setList(l), () => {});
    return () => void (live = false);
  }, [instance.id, instance.lastPlayed]);
  // Says nothing until it knows, instead of claiming there are no worlds.
  if (!list) return <div className="jump" aria-busy="true" />;
  return (
    <JumpList
      entries={[...list.worlds.slice(0, 3), ...list.servers].slice(0, 3).map((world) => ({ instance, world }))}
      where={({ world }) => (world.kind === 'Server' ? world.id : `${world.kind} world`)}
      text={list.quickPlay ? DIRECT : `Minecraft ${instance.mc} opens at the title screen.`}
    />
  );
}

const CELLS = Array.from({ length: 48 }, (_, i) => i);

export const Building = ({ session }: { session: Session }) => (
  <div className="building" role="status">
    <div>
      <h2>{session.title}</h2>
      <span className="mono pct">{session.pct}%</span>
    </div>
    <div className="cells" aria-hidden="true">
      {CELLS.map((n) => <span key={n} className={n < (session.pct / 100) * CELLS.length ? 'on' : ''} />)}
    </div>
    <div>
      {session.steps.map((s) => (
        <span key={s.id} className={s.id === session.step ? '' : 'mid'}>{s.label} <span className="mono">{s.value}</span></span>
      ))}
      <button type="button" className="btn small" onClick={() => stop(session.instanceId)}>Cancel</button>
    </div>
  </div>
);

function Running({ instance, session }: { instance: Instance; session: Session }) {
  const [now, setNow] = useState(Date.now());
  const tray = useStore((s) => s.settings.tray);
  const mac = useStore((s) => s.platform === 'darwin');
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="live-panel">
      <div className="grow">
        <h2><i className="dot" />{instance.name} is running</h2>
        <p>
          {session.demo ? 'Demo mode. Sign in under Settings to play the full game.'
            : tray ? `The launcher stays open in the ${mac ? 'menu bar' : 'tray'}.` : 'You can close the launcher, the game keeps running.'}
        </p>
      </div>
      <span className="mono clock">{clock(Math.max(0, Math.floor((now - (session.startedAt ?? now)) / 1000)))}</span>
      <button type="button" className="btn tall" onClick={() => go({ page: 'instance', id: instance.id, tab: 'Console' })}>Open console</button>
    </div>
  );
}

const Failed = ({ instance, session }: { instance: Instance; session: Session }) => (
  <div className="live-panel failed" role="alert">
    <div className="grow">
      <h2 className="bad">{session.startedAt ? `${instance.name} stopped unexpectedly` : `Couldn't start ${instance.name}`}</h2>
      <p className="selectable">{session.error}</p>
    </div>
    <button type="button" className="btn tall" onClick={() => go({ page: 'instance', id: instance.id, tab: 'Console' })}>Open console</button>
    <button type="button" className="btn tall" onClick={() => dismissSession(instance.id)}>Dismiss</button>
  </div>
);

function Tile({ instance, on }: { instance: Instance; on: boolean }) {
  const tag = useTag(instance);
  return (
    <button type="button" className="tile in-world" style={worldColor(instance.scene)} {...picks(instance, on)}>
      <Chunk scene={instance.scene} />
      {instance.pinned && <Pinned />}
      <span><b className="clip">{instance.name}</b><small>{versionLine(instance)}{tag.live && <>, <span className={tag.live}>{tag.text.toLowerCase()}</span></>}</small></span>
    </button>
  );
}

const NewTile = () => (
  <button type="button" className="tile" onClick={() => go({ page: 'new' })}>
    <svg viewBox="0 0 400 400" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.5" strokeDasharray="9 9" className="dim">
      <path d="M200 110 356 200 356 270 200 360 44 270 44 200Z" />
      <path d="M44 200 200 290 356 200M200 290V360" />
      <path strokeDasharray="none" d="M200 180v40M165 200h70" />
    </svg>
    <span><b>New instance</b><small>Or drop a modpack file here</small></span>
  </button>
);

/** What the World view shows of an instance, or of the library with none selected, side by side to fit above the grid. */
const Banner = ({ instance }: { instance?: Instance }) => (instance ? (
  <section className="banner" aria-label="Selected instance">
    <div className="banner-info">
      <h1 style={{ fontSize: titleSize(instance.name, 56) }}>{instance.name}</h1>
      <Facts instance={instance} />
      <Actions instance={instance} />
    </div>
    <Art instance={instance} />
    <Activity instance={instance} />
  </section>
) : (
  <section className="banner" aria-label="Overview">
    <div className="banner-info"><OverviewInfo size={56} /></div>
    <OverviewArt />
    <RecentWorlds />
  </section>
));

function Grid({ instance }: { instance?: Instance }) {
  const { groups, instances } = useArranged();
  const tiles = useRef<HTMLDivElement>(null);
  useEnter(tiles, instances, instance);
  useArrows(tiles, instances, instance);
  return (
    <main className="column">
      <Banner key={instance?.id ?? 'overview'} instance={instance} />
      <div className="bar">
        <Heading />
        <div className="views"><ViewSwitch /></div>
        <button type="button" className="btn small" onClick={() => go({ page: 'new' })}>New instance<PlusIcon /></button>
      </div>
      <div className="grow scroll" ref={tiles}>
        <Groups groups={groups}>
          {(some, last) => (
            <div className="tiles">
              {some.map((i) => <Tile key={i.id} instance={i} on={i.id === instance?.id} />)}
              {last && <NewTile />}
            </div>
          )}
        </Groups>
      </div>
    </main>
  );
}
