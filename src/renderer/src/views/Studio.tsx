import { useEffect, useRef, useState, type ReactNode } from 'react';
import { studioCannot } from '@shared/studio';
import type { Instance, LogLine, StudioOutcome, StudioProblem, StudioProject } from '@shared/types';
import { xl } from '../api';
import { dayTime, titleSize, versionLine } from '../format';
import { Select } from '../select';
import { attempt, go, installing, phaseOf, runStudio, selectedInstance, showInstance, stop, studioProject, useStore } from '../store';
import {
  ArrowIcon, Chunk, Key, PlayFilledIcon, PlusIcon, StopFilledIcon, useAdvanced, useEscape, useOpenFolder, worldColor,
} from '../ui';
import { Building } from './Library';

const instanceOf = (project: StudioProject | undefined) => (s: { instances: Instance[] }) => s.instances.find((i) => i.id === project?.instanceId);
/** The job that builds a project, while there is one. */
const buildOf = (id: string) => (s: { jobs: ReturnType<typeof useStore.getState>['jobs'] }) =>
  Object.values(s.jobs).find((j) => j.studioId === id && (j.state === 'running' || j.state === 'paused'));

export function Studio() {
  const projects = useStore((s) => s.studio);
  const project = useStore(studioProject);
  const [creating, setCreating] = useState(false);
  useEscape(() => setCreating(false));

  if (!projects.length && !creating) return <Empty onNew={() => setCreating(true)} />;
  return (
    <div className="page">
      <aside className="instances" aria-label="Mods">
        <header>
          <h2>Mods <span className="count mono dim">{projects.length}</span></h2>
          <button type="button" className="quiet small" onClick={() => setCreating(true)}>New<PlusIcon /></button>
        </header>
        <div className="grow scroll">
          {projects.map((p) => (
            <Row key={p.id} project={p} on={!creating && p.id === project?.id} onPick={() => {
              useStore.setState({ studioSelected: p.id });
              setCreating(false);
            }} />
          ))}
        </div>
      </aside>
      {creating ? <NewMod onClose={() => setCreating(false)} /> : project && <Stage key={project.id} project={project} />}
    </div>
  );
}

const Empty = ({ onNew }: { onNew: () => void }) => (
  <main className="empty">
    <Chunk scene="geode" className="float" />
    <div>
      <h1>Make your first mod</h1>
      <p>Studio keeps a mod's files, builds them and tries the mod in the game. For now you write the files yourself. Making a mod from a description comes next.</p>
      <div className="actions">
        <button type="button" className="btn pri big" onClick={onNew}>New mod<PlusIcon size={18} /></button>
      </div>
    </div>
  </main>
);

function Row({ project, on, onPick }: { project: StudioProject; on: boolean; onPick: () => void }) {
  const instance = useStore(instanceOf(project));
  const busy = useStore((s) => s.studioBusy[project.id]);
  return (
    <button
      type="button" className="row in-world" style={worldColor(instance?.scene ?? 'blank')} aria-pressed={on}
      onClick={(e) => {
        onPick();
        // A click with the mouse leaves no focus behind, as in the library.
        if (e.detail) e.currentTarget.blur();
      }}
    >
      <Chunk scene={instance?.scene ?? 'blank'} className="row-art" />
      <b className="clip">{project.name}</b>
      <span className={`mono ${busy ? 'busy' : ''}`}>{busy ? (busy === 'building' ? 'Building' : 'Trying') : (instance?.mc ?? 'No instance')}</span>
    </button>
  );
}

/** Builds the mod and starts the game with it. While that game runs, it stops it. */
function TryButton({ project, instance, cannot }: { project: StudioProject; instance?: Instance; cannot: boolean }) {
  const busy = useStore((s) => s.studioBusy[project.id]);
  const build = useStore(buildOf(project.id));
  const session = useStore((s) => s.sessions[project.instanceId]);
  const taken = useStore((s) => !!installing(s.jobs, project.instanceId));
  const phase = phaseOf(session);
  const label = phase === 'running' ? 'Stop' : phase === 'launching' ? 'Preparing' : busy ? 'Building' : 'Try in game';
  const pct = phase === 'launching' ? session!.pct : busy && phase !== 'running' ? (build?.pct ?? 0) : undefined;
  return (
    <button
      type="button" className={`play ${phase === 'running' ? 'stop' : ''}`} disabled={cannot || taken || phase === 'launching' || (!!busy && phase !== 'running')}
      onClick={() => (phase === 'running' && instance ? stop(instance.id) : void runStudio(project.id, 'trying'))}
    >
      <span className="clip">{label}</span>
      {pct !== undefined ? <span className="mono">{pct}%</span> : phase === 'running' ? <StopFilledIcon /> : <PlayFilledIcon />}
    </button>
  );
}

function Stage({ project }: { project: StudioProject }) {
  const instance = useStore(instanceOf(project));
  const busy = useStore((s) => s.studioBusy[project.id]);
  const phase = useStore((s) => phaseOf(s.sessions[project.instanceId]));
  const advanced = useAdvanced();
  const openFolder = useOpenFolder();
  const cannot = instance ? studioCannot(instance) : `The instance that ${project.name} was made for is gone.`;
  const scene = instance?.scene ?? 'blank';
  return (
    <main className="stage in-world" style={worldColor(scene)}>
      <div className="stage-art"><div className="rise"><div className="float"><Chunk scene={scene} /></div></div></div>
      <div className="stage-info">
        <h1 style={{ fontSize: titleSize(project.name, 76) }}><span>{project.name}</span></h1>
        <dl className="facts">
          <dt>For</dt><dd className="clip">{instance?.name ?? 'An instance that is gone'}</dd>
          <dt>Minecraft</dt><dd className="mono">{instance ? versionLine(instance) : '-'}</dd>
          <dt>Last build</dt><dd className="mono">{project.built ? `${dayTime(project.built.at)}${project.built.ok ? '' : ", didn't build"}` : 'Not yet'}</dd>
          {advanced && <><dt>Mod ID</dt><dd className="mono selectable">{project.modId}</dd></>}
        </dl>
        <div className="stage-play">
          <div>
            <TryButton project={project} instance={instance} cannot={!!cannot} />
            <button type="button" className="btn pin" disabled={!!cannot || !!busy || phase !== 'idle'} onClick={() => void runStudio(project.id, 'building')}>Build</button>
          </div>
          <div>
            <button type="button" className="quiet" onClick={() => void attempt(xl.openStudioProject(project.id))}>{openFolder}</button>
            {instance && <button type="button" className="quiet" onClick={() => showInstance(instance.id)}>Instance</button>}
            <button type="button" className="quiet danger" disabled={!!busy} onClick={() => void attempt(xl.deleteStudioProject(project.id))}>Delete</button>
          </div>
        </div>
      </div>
      <section className="glass" aria-label="How it went">
        <Outcome project={project} instance={instance} cannot={cannot} />
      </section>
    </main>
  );
}

const CELLS = Array.from({ length: 48 }, (_, i) => i);

/** A heading with a line under it, and something to press next to them. */
const Said = ({ title, tone, children, action }: { title: ReactNode; tone?: 'bad'; children: ReactNode; action?: ReactNode }) => (
  <header>
    <div className="grow">
      <h2 className={tone}>{title}</h2>
      <p className="selectable">{children}</p>
    </div>
    {action}
  </header>
);

const OUTCOMES: Record<Exclude<StudioOutcome, 'loaded'>, (name: string) => [title: string, text: string]> = {
  crashed: (name) => [`The game crashed with ${name} in it`, 'This is what it said before it gave up.'],
  ignored: (name) => [`The game started without ${name}`, "It didn't take the mod's file for a mod. The file that tells the game about the mod may be wrong."],
  closed: (name) => [`The game closed before it said whether ${name} loaded`, 'Try it again to find out.'],
  timeout: (name) => [`The game didn't say in time whether ${name} loaded`, 'It may still be starting. The console shows what it is doing.'],
};

/** How the last build or try went, or how far the one that is going on has got. */
function Outcome({ project, instance, cannot }: { project: StudioProject; instance?: Instance; cannot?: string }) {
  const busy = useStore((s) => s.studioBusy[project.id]);
  const build = useStore(buildOf(project.id));
  const session = useStore((s) => s.sessions[project.instanceId]);
  const result = useStore((s) => s.studioResults[project.id]);
  const advanced = useAdvanced();
  const phase = phaseOf(session);
  const { name } = project;
  const console = instance && (
    <button type="button" className="btn tall" onClick={() => go({ page: 'instance', id: instance.id, tab: 'Console' })}>Open console</button>
  );

  if (cannot) return <div className="outcome"><Said title="This can't be built right now">{cannot}</Said></div>;
  if (busy === 'trying' && phase === 'launching') return <Building session={session!} />;
  if (busy === 'trying' && phase === 'running') {
    return (
      <div className="outcome" role="status">
        <Said title={<><span className="spin" style={{ display: 'inline-block', marginRight: 12 }} />Waiting for the game</>}>
          It is starting with {name} in it. Its log says when the mod has loaded.
        </Said>
      </div>
    );
  }
  if (busy) {
    const pct = build?.pct ?? 0;
    return (
      <div className="building" role="status">
        <div><h2>Building {name}</h2><span className="mono pct">{pct}%</span></div>
        <div className="cells" aria-hidden="true">{CELLS.map((n) => <span key={n} className={n < (pct / 100) * CELLS.length ? 'on' : ''} />)}</div>
        <div><span className="mid">Gets what the game is made of, then builds the mod against it.</span></div>
      </div>
    );
  }
  if (!result) {
    return <div className="outcome"><Said title="Not built yet">Change the mod's files in its folder, then build it here, or try it in the game.</Said></div>;
  }
  if (result.error) return <div className="outcome failed" role="alert"><Said title={`Couldn't build ${name}`} tone="bad">{result.error}</Said></div>;
  if (result.build && !result.build.ok) return <Mistakes name={name} problems={result.build.problems} advanced={advanced} />;
  if (result.outcome === 'loaded') {
    return (
      <div className="outcome">
        <Said title={<><i className="dot" />{name} loaded</>} action={console}>
          The game got to its title screen with the mod in it.{result.log.length ? ' It had this to say about the mod.' : ''}
        </Said>
        <Lines lines={result.log} />
      </div>
    );
  }
  if (result.outcome) {
    const [title, text] = OUTCOMES[result.outcome](name);
    return (
      <div className="outcome failed" role="alert">
        <Said title={title} tone="bad" action={console}>{text}</Said>
        {result.outcome === 'crashed' && <Lines lines={result.log} />}
      </div>
    );
  }
  return (
    <div className="outcome">
      <Said title={`Built in ${result.build?.seconds ?? 0} s`}>
        {advanced && result.build?.file ? `${result.build.file} is` : 'It is'} in {instance?.name ?? 'its instance'}'s mods now. Try it in the game to see it load.
      </Said>
    </div>
  );
}

function Mistakes({ name, problems, advanced }: { name: string; problems: StudioProblem[]; advanced: boolean }) {
  const mistakes = problems.filter((p) => p.error).length;
  // The whole path is for those who asked for such things. The file's name says enough to find it.
  const where = (p: StudioProblem) => (!p.file ? '' : advanced ? `${p.file}${p.line ? `:${p.line}` : ''}` : `${p.file.split('/').at(-1)}${p.line ? `, line ${p.line}` : ''}`);
  return (
    <div className="outcome failed" role="alert">
      <Said title={`${name} didn't build`} tone="bad">{mistakes === 1 ? 'One mistake keeps' : `${mistakes} mistakes keep`} it from being built. Nothing was put into the instance.</Said>
      <ul>
        {problems.map((p, n) => (
          <li key={n}><span className="grow selectable">{p.text}</span><span className="where selectable">{where(p)}</span></li>
        ))}
      </ul>
    </div>
  );
}

const Lines = ({ lines }: { lines: LogLine[] }) => (lines.length ? (
  <ul className="said">
    {lines.map((line, n) => <li key={n} className={`${line.level} selectable`}>{line.text}</li>)}
  </ul>
) : null);

function NewMod({ onClose }: { onClose: () => void }) {
  const instances = useStore((s) => s.instances);
  const selected = useStore(selectedInstance);
  const fitting = instances.filter((i) => !studioCannot(i));
  const [name, setName] = useState('');
  const [instanceId, setInstanceId] = useState(() => (fitting.find((i) => i.id === selected?.id) ?? fitting[0])?.id);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  const instance = fitting.find((i) => i.id === instanceId);

  const create = async () => {
    if (!instance || !name.trim() || busy) return;
    setBusy(true);
    const made = await attempt(xl.createStudioProject({ name, instanceId: instance.id }));
    setBusy(false);
    if (!made) return;
    // The list arrives by itself a moment later. Until then the new one is put in front here.
    useStore.setState((s) => ({ studioSelected: made.id, studio: s.studio.some((p) => p.id === made.id) ? s.studio : [made, ...s.studio] }));
    onClose();
  };

  return (
    <main className="page in-world" style={worldColor(instance?.scene ?? 'blank')}>
      <div className="half new-art"><Chunk key={instance?.scene} scene={instance?.scene ?? 'blank'} className="rise" /></div>
      <form className="new-form scroll" onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}>
        <header className="between">
          <h1>New mod</h1>
          <button type="button" className="btn small" disabled={busy} onClick={onClose}>Cancel <Key of="Esc" alone /></button>
        </header>
        <div className="stack">
          <label htmlFor="sm-name">Name</label>
          <input id="sm-name" ref={field} className="name-input" value={name} maxLength={60} placeholder="Ruby Mod" autoComplete="off" onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="stack">
          <span className="label">Instance</span>
          {fitting.length ? (
            <>
              <Select
                label="Instance" value={instanceId} onChange={setInstanceId}
                choices={fitting.map((i) => ({ value: i.id, label: i.name, note: versionLine(i) }))}
              />
              <p>The mod is built for this instance and tried in it. It can use what the instance's other mods offer.</p>
            </>
          ) : (
            <>
              <p>Studio makes mods for Fabric on Minecraft 26.1 and newer so far, and none of your instances is that. Make one, then come back here.</p>
              <div className="actions"><button type="button" className="btn" onClick={() => go({ page: 'new' })}>New instance<PlusIcon /></button></div>
            </>
          )}
        </div>
        <footer>
          <button type="submit" className="btn pri" disabled={!instance || !name.trim() || busy}>Start mod<ArrowIcon size={20} /></button>
        </footer>
      </form>
    </main>
  );
}
