import { useEffect, useState } from 'react';
import type { Instance, Runtime } from '@shared/types';
import { xl } from '../api';
import { go, openDialog, selectedInstance, showInstance, showServer, useStore } from '../store';

interface Activity {
  id: string;
  text: string;
  open?: () => void;
  playing?: boolean;
}

/** What is being started, played or installed right now. */
function useActivity(): Activity[] {
  const { instances, sessions, servers, serverSessions, jobs } = useStore();
  const name = (id: string) => instances.find((i) => i.id === id)?.name ?? 'Minecraft';
  return [
    ...Object.values(sessions).filter((s) => s.phase !== 'ended').map((s) => ({
      id: s.instanceId,
      text: s.phase === 'running' ? `${name(s.instanceId)} is running` : `Starting ${name(s.instanceId)} ${s.pct}%`,
      open: () => showInstance(s.instanceId),
      playing: s.phase === 'running',
    })),
    ...Object.values(serverSessions).filter((s) => s.phase !== 'ended').map((s) => {
      const server = servers.find((x) => x.id === s.serverId)?.name ?? 'Server';
      return {
        id: s.serverId,
        text: s.phase === 'running' ? `${server} is running` : s.phase === 'stopping' ? `Stopping ${server}` : `Starting ${server}`,
        open: () => showServer(s.serverId),
        playing: s.phase === 'running',
      };
    }),
    ...Object.values(jobs).filter((j) => j.state === 'running' || j.state === 'paused').map((j) => ({
      id: j.id,
      text: j.state === 'paused' ? `${j.title} waits for the game` : `Installing ${j.title} ${j.pct}%`,
      open: j.instanceId ? () => showInstance(j.instanceId!) : undefined,
    })),
  ];
}

/** The exact Java an instance runs on, or which one it is going to get. */
function useJava(instance: Instance | undefined): string {
  const page = useStore((s) => s.route.page);
  const starting = useStore((s) => Object.values(s.sessions).filter((x) => x.phase === 'launching').length);
  const mac = useStore((s) => s.platform === 'darwin');
  const [runtimes, setRuntimes] = useState<Runtime[]>();
  useEffect(() => {
    let live = true;
    xl.runtimes().then((r) => live && setRuntimes(r), () => {});
    return () => void (live = false);
    // Starting a game can install a runtime, and Settings can add or remove one.
  }, [page, starting]);

  if (!instance || !runtimes) return '';
  const used = runtimes.find((r) => (instance.java === 'auto' ? !r.found && r.major === instance.javaMajor : r.id === instance.java));
  if (used) return `Java ${used.build.split('-')[0]} · ${mac && used.arch === 'x64' ? 'Intel' : used.arch}`;
  return instance.javaMajor ? `Java ${instance.javaMajor} · not installed yet` : '';
}

/** The narrow strip along the bottom of the window. */
export function StatusBar() {
  const version = useStore((s) => s.version);
  const account = useStore((s) => s.accounts.find((a) => a.active));
  const instance = useStore((s) => {
    const { route } = s;
    return route.page === 'instance' ? s.instances.find((i) => i.id === route.id) : selectedInstance(s);
  });
  const java = useJava(instance);
  const [first, ...others] = useActivity();
  const text = first && `${first.text}${others.length ? `, ${others.length} more` : ''}`;

  return (
    <footer className="status">
      <button type="button" title="About XLauncher" onClick={() => openDialog('about')}>XLauncher {version}</button>
      {/* How the instance runs, set apart from the launcher itself. */}
      <span className="playing-as">
        <button type="button" onClick={() => go({ page: 'settings' })}>{account ? `Signed in as ${account.name}` : 'Demo mode'}</button>
        {java && instance && (
          <>
            <span aria-hidden="true">·</span>
            <button type="button" className="clip" title={`Java options for ${instance.name}`} onClick={() => go({ page: 'instance', id: instance.id, tab: 'Options' })}>{java}</button>
          </>
        )}
      </span>
      <span className="grow" />
      {first?.open ? <button type="button" className="busy" onClick={first.open}><i className={first.playing ? 'dot' : 'spin'} /><span className="clip">{text}</span></button>
        : first && <span className="busy"><i className="spin" /><span className="clip">{text}</span></span>}
    </footer>
  );
}
