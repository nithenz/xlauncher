import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import type { Account, Instance, Scene, SignInEvent } from '@shared/types';
import { message, xl } from './api';
import { chunkUrl, sceneColor, type Picture } from './chunk';
import { attempt, closeDialog, installing, leaveField, phaseOf, play, stop, toast, useStore } from './store';

export const Chunk = ({ scene, className }: { scene: Picture; className?: string }) => (
  <img src={chunkUrl(scene)} alt="" className={className} draggable={false} />
);

/** Points right, and down inside an .opener that is open. */
export const Chevron = () => (
  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 1 4 4-4 4" /></svg>
);

/** Gives an element the color of a world, or gray for the blank one. Use it with the class in-world. */
export const worldColor = (scene: Scene | 'blank') => ({ '--world': scene === 'blank' ? 'var(--dim)' : sceneColor(scene) }) as CSSProperties;

export const useMac = () => useStore((s) => s.platform === 'darwin');

/** The app that shows files, where every computer has the same one. */
const FILES_APP: Partial<Record<NodeJS.Platform, string>> = { darwin: 'Finder', win32: 'File Explorer' };
const useFilesApp = () => useStore((s) => FILES_APP[s.platform]);

/** What showing a file in its folder is called, by the name of the app that opens. */
export const useShowFile = () => {
  const app = useFilesApp();
  return app ? `Show in ${app}` : 'Show in folder';
};

/** The same for opening a folder. */
export const useOpenFolder = () => {
  const app = useFilesApp();
  return app ? `Open in ${app}` : 'Open folder';
};

/** Whether to show paths and technical details. */
export const useAdvanced = () => useStore((s) => s.settings.mode !== 'default');

/** Loads something and loads it again when asked or when a dependency changes. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]): [T | undefined, () => void] {
  const [value, setValue] = useState<T>();
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    void attempt(load()).then((v) => live && v !== undefined && setValue(v));
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, round]);
  return [value, useCallback(() => setRound((n) => n + 1), [])];
}

/** Runs something on Escape, unless what is open on top or has the focus uses the key itself. Holding the key down does it only once. */
export function useEscape(run: () => void) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const s = useStore.getState();
      if (e.key !== 'Escape' || e.repeat || e.defaultPrevented || e.isComposing || s.palette || s.dialog) return;
      leaveField();
      run();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
}

/** A dialog on top of the page. It keeps the focus inside, closes on Escape or a click next to it, and gives the focus back. */
export function Modal({ title, className, first, children }: {
  /** The id of its heading. */
  title: string;
  className: string;
  /** What has the focus at the start, if not the first button in it. */
  first?: RefObject<HTMLElement | null>;
  children: (close: () => void) => ReactNode;
}) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    box.current?.showModal();
    first?.current?.focus();
  }, [first]);
  const close = () => box.current?.close();
  return (
    <dialog ref={box} className={`modal ${className}`} aria-labelledby={title} onClose={closeDialog} onClick={(e) => e.target === e.currentTarget && close()}>
      <div>{children(close)}</div>
    </dialog>
  );
}

/** A path with its last part standing out, a button to copy it and one to get there. The short form shows only the last part, and still copies all of it. */
export function PathLine({ name, path, short, missing, open }: { name: string; path: string; short?: boolean; missing?: boolean; open?: { label: string; run: () => Promise<void> } }) {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1;
  return (
    <div className="path">
      <span className="grow mono selectable" title={short ? path : undefined}>{!short && <span>{path.slice(0, cut)}</span>}{path.slice(cut)}</span>
      {missing && <span className="dim">Not there yet</span>}
      <button type="button" className="quiet tiny" aria-label={`Copy path: ${name}`} onClick={() => void attempt(xl.copyText(path).then(() => toast('Path copied.')))}>Copy</button>
      {open && (
        <button type="button" className="quiet tiny" disabled={missing} aria-label={`${open.label}: ${name}`} onClick={() => void attempt(open.run)}>{open.label}</button>
      )}
    </div>
  );
}

/** A shortcut with a cap for each key, written the way the computer it runs on does. Alone is without ⌘ or Ctrl. */
export function Key({ of, alone }: { of: string; alone?: boolean }) {
  const mac = useMac();
  return <kbd className="keys">{!alone && <kbd>{mac ? '⌘' : 'Ctrl'}</kbd>}<kbd>{of}</kbd></kbd>;
}

export interface Option<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  /** Shown after the label when there is something to count. */
  count?: number;
  tone?: 'warn' | 'bad';
}

export function Segmented<T extends string>(props: {
  label: string;
  value: T | undefined;
  options: Option<T>[];
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div role="group" aria-label={props.label} className={`seg ${props.className ?? ''}`}>
      {props.options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === props.value} disabled={o.disabled} onClick={() => props.onChange(o.value)}>
          {o.icon}{o.label}{!!o.count && <span className={`mono ${o.tone ?? ''}`}>{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

export const Switch = ({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) => (
  <button type="button" role="switch" className="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}>
    <span />
  </button>
);

/** Follows the pointer while dragging and saves only once it is let go. */
export function Memory({ id, label, value, onChange, heading }: { id: string; label: string; value: number; onChange: (gb: number) => void; heading?: boolean }) {
  const total = useStore((s) => s.totalMemory);
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const text = <label htmlFor={id}>{label}</label>;
  const save = () => draft !== value && onChange(draft);
  return (
    <div className="stack">
      <div className="between">
        {heading ? <h2>{text}</h2> : text}
        <span className="mono">{draft} GB</span>
      </div>
      <input
        id={id} type="range" min={Math.min(2, value)} max={Math.max(4, value, Math.min(32, total - 2))} step={1} value={draft}
        onChange={(e) => setDraft(Number(e.target.value))} onPointerUp={save} onKeyUp={save} onBlur={save}
      />
    </div>
  );
}

/** Named says which instance it is for, where nothing else does. */
export function PlayButton({ instance, compact, named }: { instance: Instance; compact?: boolean; named?: boolean }) {
  const session = useStore((s) => s.sessions[instance.id]);
  const job = useStore((s) => installing(s.jobs, instance.id));
  const phase = phaseOf(session);
  const label = job ? (job.state === 'paused' ? 'Paused' : 'Installing') : phase === 'idle' ? 'Play' : phase === 'running' ? 'Stop' : 'Preparing';
  const pct = job ? job.pct : phase === 'launching' ? session!.pct : undefined;
  return (
    <button
      type="button" className={`play ${compact ? 'compact' : ''} ${phase === 'running' ? 'stop' : ''}`} disabled={!!job || phase === 'launching'}
      onClick={() => (phase === 'running' ? stop(instance.id) : play(instance.id))}
    >
      <span className="clip">{label}{named && ` ${instance.name}`}</span>
      {pct !== undefined ? <span className="mono">{pct}%</span> : phase === 'running' ? <StopFilledIcon /> : <PlayFilledIcon />}
    </button>
  );
}

/** Pins an instance above the others, or lets it go again. */
export function PinButton({ instance }: { instance: Instance }) {
  const { id, name, pinned } = instance;
  const label = pinned ? 'Unpin' : 'Pin';
  return (
    <button
      type="button" className={`btn pin ${pinned ? 'on' : ''}`} aria-label={`${label} ${name}`}
      onClick={() => void attempt(xl.updateInstance(id, { pinned: !pinned }))}
    >{pinned ? <PinOffIcon size={18} /> : <PinIcon size={18} />}{label}</button>
  );
}

export function Face({ account, size }: { account?: Account; size: number }) {
  if (account?.face) return <img className="face" src={account.face} width={size} height={size} alt="" />;
  return (
    <svg className="face" width={size} height={size} viewBox="0 0 8 8" shapeRendering="crispEdges" aria-hidden="true">
      <path fill="var(--raise)" d="M0 0h8v8H0z" />
      <path fill="var(--dim)" d="M0 0h8v2H0zM0 2h1v1H0zM7 2h1v1H7zM2 4h1v1H2zM5 4h1v1H5zM3 6h2v1H3z" />
    </svg>
  );
}

export const PlayIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 4v16l13 -8l-13 -8" /></svg>
);

export const ArrowIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l14 0" /><path d="M15 16l4 -4" /><path d="M15 8l4 4" /></svg>
);

export const PlusIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5l0 14" /><path d="M5 12l14 0" /></svg>
);

export const SettingsIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10.325 4.317c.426 -1.756 2.924 -1.756 3.35 0a1.724 1.724 0 0 0 2.573 1.066c1.543 -.94 3.31 .826 2.37 2.37a1.724 1.724 0 0 0 1.065 2.572c1.756 .426 1.756 2.924 0 3.35a1.724 1.724 0 0 0 -1.066 2.573c.94 1.543 -.826 3.31 -2.37 2.37a1.724 1.724 0 0 0 -2.572 1.065c-.426 1.756 -2.924 1.756 -3.35 0a1.724 1.724 0 0 0 -2.573 -1.066c-1.543 .94 -3.31 -.826 -2.37 -2.37a1.724 1.724 0 0 0 -1.065 -2.572c-1.756 -.426 -1.756 -2.924 0 -3.35a1.724 1.724 0 0 0 1.066 -2.573c-.94 -1.543 .826 -3.31 2.37 -2.37c1 .608 2.296 .07 2.572 -1.065" /><path d="M9 12a3 3 0 1 0 6 0a3 3 0 0 0 -6 0" /></svg>
);

export const SortIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 6h16" /><path d="M6 12h12" /><path d="M9 18h6" /></svg>
);

export const ListIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l11 0" /><path d="M9 12l11 0" /><path d="M9 18l11 0" /><path d="M5 6l0 .01" /><path d="M5 12l0 .01" /><path d="M5 18l0 .01" /></svg>
);

export const GridIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 6a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2l0 -12" /><path d="M4 12l16 0" /><path d="M12 4l0 16" /></svg>
);

export const PinIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 4.5l-4 4l-4 1.5l-1.5 1.5l7 7l1.5 -1.5l1.5 -4l4 -4" /><path d="M9 15l-4.5 4.5" /><path d="M14.5 4l5.5 5.5" /></svg>
);

export const PinOffIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 4.5l-3.25 3.25" /><path d="M9.182 9.182l-2.182 .818l-1.5 1.5l7 7l1.5 -1.5l.818 -2.182" /><path d="M16.25 12.25l3.25 -3.25" /><path d="M9 15l-4.5 4.5" /><path d="M14.5 4l5.5 5.5" /><path d="M3 3l18 18" /></svg>
);

export const StarIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 17.75l-6.172 3.245l1.179 -6.873l-5 -4.867l6.9 -1l3.086 -6.253l3.086 6.253l6.9 1l-5 4.867l1.179 6.873l-6.158 -3.245" /></svg>
);

export const StarFilledIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8.243 7.34l-6.38 .925l-.113 .023a1 1 0 0 0 -.44 1.684l4.622 4.499l-1.09 6.355l-.013 .11a1 1 0 0 0 1.464 .944l5.706 -3l5.693 3l.1 .046a1 1 0 0 0 1.352 -1.1l-1.091 -6.355l4.624 -4.5l.078 -.085a1 1 0 0 0 -.633 -1.62l-6.38 -.926l-2.852 -5.78a1 1 0 0 0 -1.794 0l-2.853 5.78z" /></svg>
);

export const PlayFilledIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 4v16a1 1 0 0 0 1.524 .852l13 -8a1 1 0 0 0 0 -1.704l-13 -8a1 1 0 0 0 -1.524 .852z" /></svg>
);

export const StopFilledIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 2h-14a3 3 0 0 0 -3 3v14a3 3 0 0 0 3 3h14a3 3 0 0 0 3 -3v-14a3 3 0 0 0 -3 -3z" /></svg>
);

export const Glyph = ({ size }: { size: number }) => (
  <svg className="glyph" width={size} height={size} viewBox="0 0 5 5" shapeRendering="crispEdges" role="img" aria-label="XLauncher">
    <path fill="currentColor" d="M0 0h1v1H0zM4 0h1v1H4zM1 1h1v1H1zM3 1h1v1H3zM2 2h1v1H2zM1 3h1v1H1zM3 3h1v1H3zM0 4h1v1H0zM4 4h1v1H4z" />
  </svg>
);

/** Shows a code to type on Microsoft's page and waits for the answer. */
export function SignIn({ onDone, children }: { onDone: () => void; children?: ReactNode }) {
  const ready = useStore((s) => s.signInReady);
  const [code, setCode] = useState<{ code: string; url: string; expiresAt: number }>();
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [round, setRound] = useState(0);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!ready) return;
    let live = true;
    setCode(undefined);
    setError('');
    xl.startSignIn().then((c) => live && setCode(c), (e: unknown) => live && setError(message(e)));
    const off = xl.on((name, payload) => {
      if (name !== 'signIn' || !live) return;
      const event = payload as SignInEvent;
      if (event.state === 'done') onDone();
      if (event.state === 'failed') {
        setCode(undefined);
        setError(event.message);
      }
    });
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      live = false;
      off();
      clearInterval(timer);
      void xl.cancelSignIn();
    };
    // Starting again is deliberate only when the person asks for a new code.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, round]);

  if (!ready) {
    return (
      <div className="code-card">
        <h2>Sign-in isn't set up in this build</h2>
        <p>It needs an Azure client ID that Mojang has approved. The README has the steps. Until then Minecraft runs in demo mode.</p>
        {children && <div className="actions">{children}</div>}
      </div>
    );
  }
  const left = code ? Math.max(0, Math.round((code.expiresAt - now) / 1000)) : 0;
  return (
    <div className="code-card">
      <p className={error && 'bad'}>{error || (code ? `Enter this code at ${code.url.replace(/^https:\/\/(www\.)?/, '')}` : 'Asking Microsoft for a code')}</p>
      {!error && <div className="mono code selectable">{code?.code ?? '········'}</div>}
      <div className="actions">
        {error ? (
          <button type="button" className="btn pri" onClick={() => setRound(round + 1)}>Get a new code</button>
        ) : (
          <>
            <button type="button" className="btn pri" disabled={!code} onClick={() => code && void attempt(async () => {
              await xl.copyText(code.code);
              setCopied(true);
              await xl.openExternal(code.url);
            })}>Copy code and open browser</button>
            <button type="button" className="btn" disabled={!code} onClick={() => code && void attempt(async () => {
              await xl.copyText(code.code);
              setCopied(true);
            })}>{copied ? 'Copied' : 'Copy code'}</button>
          </>
        )}
        {children}
      </div>
      {code && (
        <div className="waiting"><span className="spin" />Waiting for sign-in. The code runs out in <span className="mono">{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</span></div>
      )}
    </div>
  );
}
