import { useEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from 'react';
import { pinnedFirst, sortInstances } from '@shared/sort';
import type { Instance, Session, Settings, WorldList } from '@shared/types';
import { LOADER_NAMES } from '@shared/types';
import { xl } from '../api';
import type { Choice } from '../filter';
import { clock, dayTime, javaLabel, titleSize, versionLine } from '../format';
import { Select } from '../select';
import {
  dismissSession, go, installing, openInstance, phaseOf, play, saveSettings, selectedInstance, stop, useStore, type Tab,
} from '../store';
import { ArrowIcon, Chunk, GridIcon, ListIcon, PinButton, PinIcon, PlayButton, PlayIcon, PlusIcon, Segmented, SortIcon, useMac, worldColor } from '../ui';

const ViewSwitch = () => {
  const view = useStore((s) => s.settings.view);
  return (
    <Segmented
      label="View" className="small" value={view} onChange={(v) => saveSettings({ view: v })}
      options={[{ value: 'world', label: 'World', icon: <ListIcon /> }, { value: 'grid', label: 'Grid', icon: <GridIcon /> }]}
    />
  );
};

const ORDERS: Choice<Settings['sort']>[] = [
  { value: 'played', label: 'Last played (default)' },
  { value: 'created', label: 'Last created' },
  { value: 'opened', label: 'Last opened' },
];

/** The instances in the picked order, with the pinned ones first, for the list and the grid. */
function useSorted(): Instance[] {
  const instances = useStore((s) => s.instances);
  const sort = useStore((s) => s.settings.sort);
  return useMemo(() => pinnedFirst(sortInstances(instances, sort)), [instances, sort]);
}

function openTab(id: string, tab: Tab) {
  openInstance(id);
  go({ page: 'instance', id, tab });
}

/**
 * Enter opens an instance's details, and with ⌘ or Ctrl it plays the instance. That is the one in the list with the focus,
 * or else the selected one. Any other button with the focus keeps Enter for itself.
 */
function useEnter(list: RefObject<HTMLElement | null>, instances: Instance[], selected?: Instance) {
  const mac = useMac();
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const s = useStore.getState();
      if (e.key !== 'Enter' || e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey || s.palette || s.dialog) return;
      const focused = document.activeElement ?? document.body;
      const own = instances[[...(list.current?.children ?? [])].indexOf(focused)];
      const instance = own ?? selected;
      const plays = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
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
 * which in the grid is several instances further. Left and right are for the grid only.
 */
function useArrows(list: RefObject<HTMLElement | null>, instances: Instance[], selected: Instance) {
  const sort = useStore((s) => s.settings.sort);

  // Coming back to a long list, the selected instance may be further down. Opening it, pinning it or another order can move it too.
  useEffect(() => {
    list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [list, sort, selected.lastOpened, selected.pinned]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const items = [...(list.current?.children ?? [])] as HTMLElement[];
      const across = items.filter((item) => item.offsetTop === items[0]!.offsetTop).length;
      const step = { ArrowDown: across, ArrowUp: -across, ...(across > 1 && { ArrowRight: 1, ArrowLeft: -1 }) }[e.key];
      const s = useStore.getState();
      const focused = document.activeElement ?? document.body;
      const inList = !!list.current?.contains(focused);
      if (!step || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || s.palette || s.dialog || !(inList || focused === document.body)) return;
      e.preventDefault();
      const at = instances.findIndex((i) => i.id === selected.id) + step;
      const item = items[at];
      if (!instances[at] || !item) return;
      useStore.setState({ selected: instances[at].id });
      item.scrollIntoView({ block: 'nearest' });
      if (inList) item.focus();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [list, instances, selected.id]);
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

/** The heading of the list and the grid, with the button that sorts both. */
function Heading() {
  const count = useStore((s) => s.instances.length);
  const sort = useStore((s) => s.settings.sort);
  return (
    <>
      <h2>Instances <span className="count mono dim">{count}</span></h2>
      <Select label="Sort by" icon={<SortIcon />} value={sort} choices={ORDERS} onChange={(v) => saveSettings({ sort: v })} />
    </>
  );
}

export function Library() {
  const view = useStore((s) => s.settings.view);
  const selected = useStore(selectedInstance);
  if (!selected) return <Empty />;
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

function World({ instance }: { instance: Instance }) {
  const instances = useSorted();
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
          {instances.map((i) => <Row key={i.id} instance={i} on={i.id === instance.id} />)}
        </div>
        <footer><ViewSwitch /></footer>
      </aside>

      <main key={instance.id} className="stage">
        <Art instance={instance} />
        <div className="stage-info">
          <h1 style={{ fontSize: titleSize(instance.name, 76) }}><span>{instance.name}</span></h1>
          <Facts instance={instance} />
          <Actions instance={instance} />
        </div>
        <Activity instance={instance} />
      </main>
    </div>
  );
}

function Jump({ instance }: { instance: Instance }) {
  const [list, setList] = useState<WorldList>();
  useEffect(() => {
    let live = true;
    xl.worlds(instance.id).then((l) => live && setList(l), () => {});
    return () => void (live = false);
  }, [instance.id, instance.lastPlayed]);
  const entries = [...(list?.worlds ?? []).slice(0, 3), ...(list?.servers ?? [])].slice(0, 3);
  const direct = list?.quickPlay ?? true;
  // Says nothing until it knows, instead of claiming there are no worlds.
  if (!list) return <div className="jump" aria-busy="true" />;
  return (
    <div className="jump">
      <div>
        <h2>{entries.length ? 'Jump back in' : 'No worlds yet'}</h2>
        <p>
          {!entries.length ? 'Worlds you create and servers you add show up here.'
            : direct ? 'Skips the title screen and loads straight into the world.'
            : `Minecraft ${instance.mc} opens at the title screen.`}
        </p>
      </div>
      {entries.map((w) => (
        <div key={`${w.kind}-${w.id}`}>
          <div>
            <h3 className="clip">{w.name}</h3>
            <button
              type="button" className="btn small get" aria-label={`${w.kind === 'Server' ? 'Join' : 'Play'} ${w.name}`}
              onClick={() => play(instance.id, w.kind === 'Server' ? { server: w.id } : { world: w.id })}
            ><PlayIcon /></button>
          </div>
          <p>
            <span className="clip">{w.kind === 'Server' ? w.id : `${w.kind} world`}</span>
            <span>{w.lastPlayed ? dayTime(w.lastPlayed) : 'Server'}</span>
          </p>
        </div>
      ))}
    </div>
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

/** What the World view shows of an instance, side by side to fit above the grid. */
const Banner = ({ instance }: { instance: Instance }) => (
  <section className="banner" aria-label="Selected instance">
    <div className="banner-info">
      <h1 style={{ fontSize: titleSize(instance.name, 56) }}>{instance.name}</h1>
      <Facts instance={instance} />
      <Actions instance={instance} />
    </div>
    <Art instance={instance} />
    <Activity instance={instance} />
  </section>
);

function Grid({ instance }: { instance: Instance }) {
  const instances = useSorted();
  const tiles = useRef<HTMLDivElement>(null);
  useEnter(tiles, instances, instance);
  useArrows(tiles, instances, instance);
  return (
    <main className="column">
      <Banner key={instance.id} instance={instance} />
      <div className="bar">
        <Heading />
        <div style={{ width: 220 }}><ViewSwitch /></div>
      </div>
      <div className="grow scroll">
        <div className="tiles" ref={tiles}>
          {instances.map((i) => <Tile key={i.id} instance={i} on={i.id === instance.id} />)}
          <button type="button" className="tile" onClick={() => go({ page: 'new' })}>
            <svg viewBox="0 0 400 400" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.5" strokeDasharray="9 9" className="dim">
              <path d="M200 110 356 200 356 270 200 360 44 270 44 200Z" />
              <path d="M44 200 200 290 356 200M200 290V360" />
              <path strokeDasharray="none" d="M200 180v40M165 200h70" />
            </svg>
            <span><b>New instance</b><small>Or drop a modpack file here</small></span>
          </button>
        </div>
      </div>
    </main>
  );
}
