import { useEffect, useRef, useState } from 'react';
import type { Server, ServerOptions, ServerSession } from '@shared/types';
import { DEFAULT_PORT, DIFFICULTIES, GAME_MODES, LOADER_NAMES, SCENES } from '@shared/types';
import { xl } from '../api';
import { bytes, day, dayInline, dayTime, titleSize, versionLine } from '../format';
import { attempt, go, leaveField, phaseOf, play, serverPhase, showServer, toast, useStore, type ServerTab } from '../store';
import { Chunk, Memory, PlayFilledIcon, PlusIcon, Segmented, StopFilledIcon, Switch, useAdvanced, useEscape, useLoad, worldColor } from '../ui';
import { Groups, ListHeading, useArranged, useArrows, useInView } from './Arrange';
import { FactGroups, Field, LOOKS } from './Instance';
import { LogView } from './LogView';
import { WorldFacts } from './WorldFacts';

const TABS: ServerTab[] = ['Details', 'World', 'Console', 'Options'];
const address = (host: string, port: number) => (port === DEFAULT_PORT ? host : `${host}:${port}`);
const capital = (word: string) => `${word[0]!.toUpperCase()}${word.slice(1)}`;

export function ServersPage({ id, tab = 'Console' }: { id?: string; tab?: ServerTab }) {
  const servers = useStore((s) => s.servers);
  const server = servers.find((s) => s.id === id) ?? servers[0];
  const { groups, items, sort, group } = useArranged('servers', servers);
  const list = useRef<HTMLDivElement>(null);
  useEscape(() => go({ page: 'library' }));
  // Going through the list stays on the tab that is open, and doesn't count as opening each server.
  useArrows(list, items, server?.id, (to) => go({ page: 'servers', id: to, tab }));
  useInView(list, [sort, group, server?.lastStarted, server?.lastOpened]);
  if (!server) return <Empty />;
  return (
    <div className="page">
      <aside className="instances" aria-label="Servers">
        <header>
          <ListHeading list="servers" />
          <button type="button" className="quiet small" onClick={() => go({ page: 'new-server' })}>New<PlusIcon /></button>
        </header>
        <div className="grow scroll" ref={list}>
          <Groups groups={groups}>{(some) => some.map((s) => <Row key={s.id} server={s} on={s === server} />)}</Groups>
        </div>
      </aside>
      <Detail key={server.id} server={server} tab={tab} />
    </div>
  );
}

const Empty = () => (
  <main className="empty">
    <Chunk scene="city" className="float" />
    <div>
      <h1>Host your own server</h1>
      <p>It runs on this computer, and people on your network can join. It keeps its own world, apart from the ones you play alone.</p>
      <div className="actions">
        <button type="button" className="btn pri big" onClick={() => go({ page: 'new-server' })}>New server<PlusIcon size={18} /></button>
      </div>
    </div>
  </main>
);

function Row({ server, on }: { server: Server; on: boolean }) {
  const session = useStore((s) => s.serverSessions[server.id]);
  const phase = serverPhase(session);
  const [text, tone] =
    phase === 'running' ? ['Running', 'good'] : phase === 'preparing' ? [`${session!.pct}%`, 'busy']
    : phase === 'starting' ? ['Starting', 'busy'] : phase === 'stopping' ? ['Stopping', 'busy'] : [server.mc, ''];
  return (
    <button type="button" className="row in-world" style={worldColor(server.scene)} aria-pressed={on} onClick={(e) => {
      showServer(server.id);
      // As with instances: a click with the mouse leaves no focus behind, or the arrow keys would outline the server.
      if (e.detail) e.currentTarget.blur();
    }}>
      <Chunk scene={server.scene} className="row-art" />
      <b className="clip">{server.name}</b>
      <span className={`mono ${tone}`}>{text}</span>
    </button>
  );
}

function Detail({ server, tab }: { server: Server; tab: ServerTab }) {
  const { id } = server;
  const session = useStore((s) => s.serverSessions[id]);
  const advanced = useAdvanced();
  return (
    <div className="column in-world" style={worldColor(server.scene)}>
      {/* A click with the mouse leaves no focus behind here either, or the list wouldn't get the arrow keys. */}
      <div className="hero" onClick={(e) => e.detail && leaveField()}>
        <Chunk scene={server.scene} />
        <div className="grow">
          <h1 style={{ fontSize: titleSize(server.name, 48) }} className="clip">{server.name}</h1>
          <p>
            Minecraft {server.mc}{server.loader === 'vanilla' ? '' : ` with ${LOADER_NAMES[server.loader]}`}.{' '}
            {server.lastStarted ? `Last started ${dayInline(server.lastStarted)}.` : 'Not started yet.'}
          </p>
          {advanced && <p className="ident mono selectable">{id}</p>}
        </div>
        <Power id={id} session={session} />
      </div>
      {session?.phase === 'running' && <Join server={server} session={session} />}
      {session?.phase === 'ended' && session.error && <div className="strip failed" role="alert"><span className="selectable">{session.error}</span></div>}
      <div className="tabs" role="group" aria-label="Server sections" onClick={(e) => e.detail && leaveField()}>
        {TABS.map((t) => <button key={t} type="button" aria-pressed={t === tab} onClick={() => go({ page: 'servers', id, tab: t })}>{t}</button>)}
      </div>
      {tab === 'Details' && <Details server={server} session={session} />}
      {tab === 'World' && <World server={server} session={session} />}
      {tab === 'Console' && <Console id={id} session={session} />}
      {tab === 'Options' && <Options server={server} off={serverPhase(session) === 'ended'} />}
    </div>
  );
}

function Details({ server, session }: { server: Server; session?: ServerSession }) {
  const { id } = server;
  const phase = serverPhase(session);
  // Starting it for the first time makes its world, and Forge installs into its folder.
  const [size] = useLoad(() => xl.serverSize(id), [id, phase]);
  const [options] = useLoad(() => xl.serverOptions(id), [id, phase]);
  return (
    <FactGroups groups={[
      ['Setup', [
        ['ID', id],
        ['Minecraft', server.mc],
        ['Loader', [LOADER_NAMES[server.loader], server.loaderVersion].filter(Boolean).join(' ')],
        ['Runtime', server.javaMajor ? `Java ${server.javaMajor}` : 'Java'],
        ['Memory', `${server.ram} GB`],
        ['Port', options?.port.toString()],
      ]],
      ['Activity', [
        ['Last started', server.lastStarted ? dayTime(server.lastStarted) : 'Not yet'],
        ['Created', day(server.created)],
        ['Size', size === undefined ? 'Measuring' : bytes(size)],
      ]],
    ]} />
  );
}

/** The same facts as for a world of an instance. A server has only one. */
function World({ server, session }: { server: Server; session?: ServerSession }) {
  const phase = serverPhase(session);
  const off = phase === 'ended';
  // A server saves every few minutes, and nothing says when.
  const [minute, setMinute] = useState(0);
  useEffect(() => {
    if (phase !== 'running') return;
    const timer = setInterval(() => setMinute((n) => n + 1), 60_000);
    return () => clearInterval(timer);
  }, [phase]);
  return (
    <main className="grow scroll">
      <div className="options info world-tab">
        {!off && <p>While the server is on, this is how its world was at the last save.</p>}
        <WorldFacts
          of={{ server: server.id }} round={`${phase} ${minute}`}
          none={<p>{off ? 'No world yet. The server makes it when it starts for the first time.' : "This world is new and hasn't been saved yet. The server does that every few minutes, and when it stops."}</p>}
        />
      </div>
    </main>
  );
}

/** Starts and stops the server. One that takes long to close can be forced to, and one that isn't up yet can be cancelled. */
function Power({ id, session }: { id: string; session?: ServerSession }) {
  const phase = serverPhase(session);
  const up = phase === 'starting' || phase === 'running';
  return (
    <div className="actions">
      {phase === 'preparing' && <button type="button" className="btn big" onClick={() => void attempt(xl.stopServer(id))}>Cancel</button>}
      {phase === 'stopping' && <button type="button" className="btn big danger" onClick={() => void attempt(xl.killServer(id))}>Force stop</button>}
      {(phase === 'ended' || up) && <button type="button" className="btn big" onClick={() => void attempt(xl.openServerFolder(id))}>Open folder</button>}
      <button
        type="button" className={`play compact ${up ? 'stop' : ''}`} disabled={phase === 'preparing' || phase === 'stopping'}
        onClick={() => void attempt(up ? xl.stopServer(id) : xl.startServer(id))}
      >
        <span>{phase === 'ended' ? 'Start' : phase === 'preparing' ? 'Preparing' : phase === 'stopping' ? 'Stopping' : 'Stop'}</span>
        {phase === 'preparing' ? <span className="mono">{session!.pct}%</span> : up ? <StopFilledIcon /> : phase === 'ended' && <PlayFilledIcon />}
      </button>
    </div>
  );
}

/** How to get onto a server that is running, and who is. */
function Join({ server, session }: { server: Server; session: ServerSession }) {
  const { port, addresses, players } = session;
  const signedIn = useStore((s) => s.accounts.some((a) => a.active));
  // They come with the last played one first.
  const instance = useStore((s) => s.instances.find((i) => i.mc === server.mc && (i.loader === server.loader || server.loader === 'vanilla')));
  const busy = useStore((s) => !!instance && phaseOf(s.sessions[instance.id]) !== 'idle');
  const places = [['This computer', 'localhost'], ...(addresses[0] ? [['Your network', addresses[0]]] : [])] as [string, string][];
  return (
    <section className="strip" aria-label="How to join">
      <dl>
        {places.map(([label, host]) => (
          <div key={label} style={{ display: 'contents' }}>
            <dt>{label}</dt>
            <dd>
              <span className="mono selectable">{address(host, port)}</span>
              <button type="button" className="quiet tiny" aria-label={`Copy address: ${label}`} onClick={() => void attempt(xl.copyText(address(host, port)).then(() => toast('Address copied.')))}>Copy</button>
            </dd>
          </div>
        ))}
      </dl>
      <div className="grow">
        <span className={players.length ? 'good' : 'mid'}>{players.length ? `Playing now: ${players.join(', ')}` : 'Nobody is playing yet.'}</span>
        <p>From outside your network, it takes port forwarding.</p>
      </div>
      {instance && (
        <button
          type="button" className="btn pri tall" disabled={!signedIn || busy} style={{ maxWidth: 260 }}
          title={!signedIn ? "Sign in first. Demo mode can't join servers" : busy ? `${instance.name} is already running` : `Plays ${instance.name}, ${versionLine(instance)}`}
          onClick={() => play(instance.id, { server: `localhost:${port}` })}
        ><span className="clip">Join with {instance.name}</span></button>
      )}
    </section>
  );
}

function Console({ id, session }: { id: string; session?: ServerSession }) {
  const phase = serverPhase(session);
  return (
    <LogView
      id={id} load={() => xl.serverLog(id)} round={session?.begun} label="Server log" openLogs={() => xl.openServerFolder(id, 'logs')}
      empty="Nothing yet. The log starts when you start the server." tone={phase === 'running' ? 'good' : session?.error ? 'bad' : 'mid'}
      status={(lines) =>
        phase === 'running' ? 'The server is running.'
        : phase === 'preparing' ? `${session!.title}, ${session!.pct}%`
        : phase === 'starting' || phase === 'stopping' ? session!.title
        : session?.error ? 'The server is off.'
        : session ? 'The server closed normally.'
        : lines ? 'From the last time.' : ''}
      below={<Send id={id} on={phase === 'running'} />}
    />
  );
}

/** Types commands into the server. The up and down keys bring back earlier ones. */
function Send({ id, on }: { id: string; on: boolean }) {
  const [text, setText] = useState('');
  const sent = useRef<string[]>([]);
  const at = useRef(0);
  const send = () => {
    const line = text.trim();
    if (!line) return;
    if (sent.current.at(-1) !== line) sent.current.push(line);
    at.current = sent.current.length;
    setText('');
    void attempt(xl.serverCommand(id, line));
  };
  return (
    <form className="send" onSubmit={(e) => {
      e.preventDefault();
      send();
    }}>
      <label htmlFor="sv-send" aria-hidden="true">&gt;</label>
      <input
        id="sv-send" aria-label="Server command" autoComplete="off" spellCheck={false} disabled={!on} value={text}
        placeholder={on ? "Type a command, such as op and a player's name" : 'Commands work while the server is running'}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
          if (!step) return;
          e.preventDefault();
          at.current = Math.min(sent.current.length, Math.max(0, at.current + step));
          setText(sent.current[at.current] ?? '');
        }}
      />
    </form>
  );
}

/** A whole number that is saved once it is typed, and goes back to what it was when it can't be used. */
function NumberField({ id, label, value, min, max, onSave }: { id: string; label: string; value: number; min: number; max: number; onSave: (n: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  return (
    <Field id={id} label={label}>
      <input
        id={id} className="field mono" inputMode="numeric" value={draft} autoComplete="off"
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, ''))}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        onBlur={() => {
          const n = Number(draft);
          if (!draft || n < min || n > max) {
            setDraft(String(value));
            toast(`${label} has to be from ${min} to ${max}.`, true);
          } else if (n !== value) onSave(n);
        }}
      />
    </Field>
  );
}

function Options({ server, off }: { server: Server; off: boolean }) {
  const { id } = server;
  const [name, setName] = useState(server.name);
  const [options, setOptions] = useState<ServerOptions>();
  // The server writes the file too, so what is in it can be different once it is off again.
  useEffect(() => {
    let live = true;
    void attempt(xl.serverOptions(id)).then((o) => live && o && setOptions(o));
    return () => void (live = false);
  }, [id, off]);
  const save = (patch: Parameters<typeof xl.updateServer>[1]) => void attempt(xl.updateServer(id, patch));
  const set = (patch: Partial<ServerOptions>) => void attempt(xl.setServerOptions(id, patch)).then((o) => o && setOptions(o));
  const pick = <T extends string>(values: readonly T[]) => values.map((v) => ({ value: v, label: capital(v) }));

  return (
    <main className="grow scroll">
      <div className="options">
        <div>
          <Field id="sv-name" label="Name">
            <input id="sv-name" className="field" value={name} maxLength={60} onChange={(e) => setName(e.target.value)}
              onBlur={() => (name.trim() ? name !== server.name && save({ name }) : setName(server.name))}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
          </Field>
          <Memory id="sv-ram" label="Memory" value={server.ram} onChange={(ram) => save({ ram })} />
          <div className="stack">
            <span className="label" id="sv-look">Look</span>
            <div className="looks" role="group" aria-labelledby="sv-look">
              {SCENES.map((s) => (
                <button key={s} type="button" aria-label={LOOKS[s]} aria-pressed={s === server.scene} onClick={() => save({ scene: s })}><Chunk scene={s} /></button>
              ))}
            </div>
          </div>
          {server.loader !== 'vanilla' && (
            <div className="ruled">
              <p className="grow">Mods go into the server's mods folder. Everyone who joins needs the same ones.</p>
              <button type="button" className="btn" onClick={() => void attempt(xl.openServerFolder(id, 'mods'))}>Open mods</button>
            </div>
          )}
          <div className="ruled">
            <p className="grow">Deleting removes the server with its world and mods.</p>
            <button type="button" className="btn danger" disabled={!off} onClick={() => void attempt(xl.deleteServer(id)).then((gone) => gone && go({ page: 'servers' }))}>Delete server</button>
          </div>
        </div>
        {options && (
          <div>
            {!off && <p className="warn">Stop the server to change these.</p>}
            <div className="locks" inert={!off}>
              <div className="stack">
                <span className="label">Game mode</span>
                <Segmented label="Game mode" value={options.gamemode} options={pick(GAME_MODES)} onChange={(gamemode) => set({ gamemode })} />
              </div>
              <div className="stack">
                <span className="label">Difficulty</span>
                <Segmented label="Difficulty" value={options.difficulty} options={pick(DIFFICULTIES)} onChange={(difficulty) => set({ difficulty })} />
              </div>
              <NumberField id="sv-players" label="Most players at once" value={options.maxPlayers} min={1} max={1000} onSave={(maxPlayers) => set({ maxPlayers })} />
              <NumberField id="sv-port" label="Port" value={options.port} min={1024} max={65535} onSave={(port) => set({ port })} />
              <div className="ruled">
                <p className="grow">{options.whitelist ? 'Only players on the whitelist can join. To add someone, type whitelist add and their name in the console.' : 'The whitelist lets in only the players you add to it.'}</p>
                <Switch label="Whitelist" on={options.whitelist} onChange={(whitelist) => set({ whitelist })} />
              </div>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
