import { useEffect, useState } from 'react';
import type { Instance, Session, WorldList } from '@shared/types';
import { LOADER_NAMES } from '@shared/types';
import { xl } from '../api';
import { clock, dayTime, javaLabel, titleSize, versionLine } from '../format';
import {
  dismissSession, go, installing, phaseOf, play, saveSettings, selectedInstance, showWorld, stop, useStore,
} from '../store';
import { Chunk, PlayButton, Segmented, worldColor } from '../ui';

const ViewSwitch = () => {
  const view = useStore((s) => s.settings.view);
  return (
    <Segmented
      label="View" className="small" value={view} onChange={(v) => saveSettings({ view: v })}
      options={[{ value: 'world', label: 'World' }, { value: 'grid', label: 'Grid' }]}
    />
  );
};

export function Library() {
  const view = useStore((s) => s.settings.view);
  const selected = useStore(selectedInstance);
  if (!selected) return <Empty />;
  return view === 'grid' ? <Grid /> : <World key={selected.id} instance={selected} />;
}

const Empty = () => (
  <main className="empty">
    <Chunk scene="meadow" className="float" />
    <div>
      <h1>Start your first world</h1>
      <p>An instance is its own copy of Minecraft, with its own version, mods and worlds. Make as many as you like.</p>
      <div className="actions">
        <button type="button" className="btn pri big" onClick={() => go({ page: 'new' })}>New instance</button>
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

function Row({ instance, on }: { instance: Instance; on: boolean }) {
  const tag = useTag(instance);
  return (
    <button
      type="button" className="row in-world" style={worldColor(instance.scene)} aria-pressed={on} onClick={() => useStore.setState({ selected: instance.id })}
      onDoubleClick={() => play(instance.id)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || !on) return;
        e.preventDefault();
        play(instance.id);
      }}
    >
      <Chunk scene={instance.scene} className="row-art" />
      <b className="clip">{instance.name}</b>
      <span className={`mono ${tag.live ?? ''}`}>{tag.text}</span>
    </button>
  );
}

function World({ instance }: { instance: Instance }) {
  const instances = useStore((s) => s.instances);
  const session = useStore((s) => s.sessions[instance.id]);
  const phase = phaseOf(session);
  const open = (tab: 'Mods' | 'Console' | 'Options') => () => go({ page: 'instance', id: instance.id, tab });
  const pct = session?.pct ?? 0;

  return (
    <div className="page">
      <aside className="instances" aria-label="Instances">
        <header>
          <h2>Instances <span className="mono dim">{instances.length}</span></h2>
          <button type="button" className="quiet small" onClick={() => go({ page: 'new' })}>New +</button>
        </header>
        <div className="grow scroll">
          {instances.map((i) => <Row key={i.id} instance={i} on={i.id === instance.id} />)}
        </div>
        <footer><ViewSwitch /></footer>
      </aside>

      <main className="stage">
        <div className="stage-art">
          <div className="rise">
            <div className={phase === 'launching' ? '' : 'float'} style={{ position: 'relative' }}>
              {phase === 'launching' && <Chunk scene={instance.scene} className="ghost" />}
              <div style={{ clipPath: phase === 'launching' ? `inset(${100 - pct}% 0 0 0)` : undefined }}><Chunk scene={instance.scene} /></div>
            </div>
          </div>
        </div>
        <div className="stage-info">
          <h1 style={{ fontSize: titleSize(instance.name, 76) }}><span>{instance.name}</span></h1>
          <dl className="facts">
            <dt>Minecraft</dt><dd className="mono">{instance.mc}</dd>
            <dt>Loader</dt><dd className="mono">{LOADER_NAMES[instance.loader]}</dd>
            <dt>Runtime</dt><dd className="mono">{javaLabel(instance)}</dd>
            <dt>Memory</dt><dd className="mono">{instance.ram} GB</dd>
          </dl>
          <div className="stage-play">
            <PlayButton instance={instance} />
            <div>
              <button type="button" className="quiet" onClick={open('Mods')}>Mods</button>
              <button type="button" className="quiet" onClick={open('Console')}>Console</button>
              <button type="button" className="quiet" onClick={open('Options')}>Options</button>
            </div>
          </div>
        </div>
        <section className="glass" aria-label="Activity">
          {phase === 'launching' ? <Building session={session!} />
            : phase === 'running' ? <Running instance={instance} session={session!} />
            : session?.error ? <Failed instance={instance} session={session} />
            : <Jump instance={instance} />}
        </section>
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
        <button key={`${w.kind}-${w.id}`} type="button" onClick={() => play(instance.id, w.kind === 'Server' ? { server: w.id } : { world: w.id })}>
          <span className="clip">{w.name}</span>
          <span>
            <span className="clip">{w.kind === 'Server' ? w.id : `${w.kind} world`}</span>
            <span>{w.lastPlayed ? dayTime(w.lastPlayed) : 'Server'}</span>
          </span>
        </button>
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

function Tile({ instance }: { instance: Instance }) {
  const tag = useTag(instance);
  return (
    <button type="button" className="tile in-world" style={worldColor(instance.scene)} onClick={() => showWorld(instance.id)}>
      <Chunk scene={instance.scene} />
      <span><b className="clip">{instance.name}</b><small>{versionLine(instance)}{tag.live && <>, <span className={tag.live}>{tag.text.toLowerCase()}</span></>}</small></span>
    </button>
  );
}

function Grid() {
  const instances = useStore((s) => s.instances);
  return (
    <main className="column">
      <div className="bar">
        <h1>Instances <span className="mono dim">{instances.length}</span></h1>
        <div style={{ width: 220 }}><ViewSwitch /></div>
      </div>
      <div className="grow scroll">
        <div className="tiles">
          {instances.map((i) => <Tile key={i.id} instance={i} />)}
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
