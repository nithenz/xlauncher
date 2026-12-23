import { create } from 'zustand';
import { sortItems } from '@shared/sort';
import type { Command, ContentKind, Instance, Job, LogLine, Server, ServerSession, Session, Settings, Snapshot } from '@shared/types';
import { message, xl } from './api';

export type Tab = 'Details' | 'Mods' | 'Worlds' | 'Screenshots' | 'Console' | 'Options' | 'Libraries' | 'Paths';
export type ServerTab = 'Console' | 'Options';
export type Route =
  | { page: 'library' }
  | { page: 'instance'; id: string; tab: Tab }
  /** With an instance to install to, and what to look for. */
  | { page: 'discover'; target?: string; kind?: ContentKind }
  /** With the server to show. Without one it is the last one that was started. */
  | { page: 'servers'; id?: string; tab?: ServerTab }
  | { page: 'settings' }
  | { page: 'new' }
  | { page: 'new-server' };

/** The tabs in the title bar, in order. Settings is no tab: it is a page of its own, behind the gear. */
export const TABS = [['library', 'Library'], ['discover', 'Discover'], ['servers', 'Servers']] as const;
export const tabOf = ({ page }: Route) => (page === 'instance' || page === 'new' ? 'library' : page === 'new-server' ? 'servers' : page);
/** The form for what the open tab is about, which ⌘N or Ctrl N opens. */
export const newPage = (route: Route) => (tabOf(route) === 'servers' ? 'new-server' : 'new');
/** The pages with a form, which close to where they were opened from. */
const isForm = ({ page }: Route) => page === 'new' || page === 'new-server';

/** What is open on top of the page. Forking has the instance it is about. */
export type Dialog = 'about' | { fork: string };

/** A link in a toast. */
export interface ToastAction {
  label: string;
  run: () => Promise<void>;
}

interface State extends Omit<Snapshot, 'sessions' | 'serverSessions' | 'jobs'> {
  ready: boolean;
  sessions: Record<string, Session>;
  serverSessions: Record<string, ServerSession>;
  jobs: Record<string, Job>;
  route: Route;
  /** Where a form was opened from. */
  back: Route;
  /** The instance picked in the library, or empty for none. Then the library shows the overview. */
  selected: string;
  palette: boolean;
  dialog?: Dialog;
  /** The instance that is being forked. */
  forking?: string;
  toasts: { id: number; text: string; bad: boolean; action?: ToastAction }[];
}

export const useStore = create<State>(() => ({
  ready: false,
  instances: [],
  settings: {} as Settings,
  accounts: [],
  sessions: {},
  servers: [],
  serverSessions: {},
  jobs: {},
  signInReady: false,
  gameDir: '',
  gameDirLabel: '',
  platform: 'darwin',
  arch: 'arm64',
  totalMemory: 8,
  version: '',
  about: [],
  route: { page: 'library' },
  back: { page: 'library' },
  selected: '',
  palette: false,
  toasts: [],
}));

const { setState: set, getState: get } = useStore;

let toastId = 0;
export function toast(text: string, bad = false, action?: ToastAction) {
  if (get().toasts.some((t) => t.text === text)) return;
  const id = ++toastId;
  set((s) => ({ toasts: [...s.toasts.slice(-2), { id, text, bad, action }] }));
  setTimeout(() => dismiss(id), 8000);
}
export const dismiss = (id: number) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));

/** Runs something that may fail and shows the reason when it does. */
export async function attempt<T>(work: Promise<T> | (() => Promise<T>)): Promise<T | undefined> {
  try {
    return await (typeof work === 'function' ? work() : work);
  } catch (error) {
    toast(message(error), true);
    return undefined;
  }
}

export const go = (route: Route) => set((s) => ({ route, back: isForm(s.route) ? s.back : s.route, palette: false }));
export const goBack = () => go(get().back);
/** Goes to the tab next to the current one, and around at the ends. From a page that is no tab, it goes to the first or the last one. */
function stepTab(by: 1 | -1) {
  const at = TABS.findIndex(([id]) => id === tabOf(get().route));
  const to = at < 0 ? (by > 0 ? 0 : TABS.length - 1) : (at + by + TABS.length) % TABS.length;
  go({ page: TABS[to]![0] });
}
export const openPalette = (palette: boolean) => set({ palette });
export const openDialog = (dialog: Dialog) => set({ dialog, palette: false });
export const closeDialog = () => set({ dialog: undefined });
export const saveSettings = (patch: Partial<Settings>) => {
  set((s) => ({ settings: { ...s.settings, ...patch } }));
  void attempt(xl.setSettings(patch));
};
/** Selects an instance and remembers that it was opened. Going through the list with the arrow keys only selects. */
export function openInstance(id: string) {
  const lastOpened = Date.now();
  set((s) => ({ selected: id, instances: s.instances.map((i) => (i.id === id ? { ...i, lastOpened } : i)) }));
  // Only the order of the list depends on it, so failing to save it is nothing to bother anyone with.
  xl.markOpened(id).catch(() => {});
}
export const deselect = () => set({ selected: '' });
/** What Library and the logo in the title bar do. In the library already, they go back to the overview. */
export function openLibrary() {
  if (get().route.page === 'library') deselect();
  go({ page: 'library' });
}
/** Shows an instance in the library, in the view that is on. */
export function showInstance(id: string) {
  openInstance(id);
  set({ route: { page: 'library' }, palette: false });
}
/** Goes to the World view, with the given instance or else the selected one. */
export function showWorld(id?: string) {
  if (id) openInstance(id);
  set({ route: { page: 'library' }, palette: false });
  if (get().settings.view !== 'world') saveSettings({ view: 'world' });
}
export function showGrid() {
  go({ page: 'library' });
  saveSettings({ view: 'grid' });
}

export const selectedInstance = (s: State): Instance | undefined => s.instances.find((i) => i.id === s.selected);

/** The instance to play when none is named: the selected one, or else the last played one, which the overview offers. */
export const nextInstance = (s: State): Instance | undefined => selectedInstance(s) ?? sortItems(s.instances, 'played')[0];

export const installing = (jobs: Record<string, Job>, instanceId: string) =>
  Object.values(jobs).find((j) => j.instanceId === instanceId && (j.state === 'running' || j.state === 'paused'));

export const phaseOf = (session: Session | undefined) => (session && session.phase !== 'ended' ? session.phase : 'idle');

/** Whether an instance is being played, started or installed, so it can't be started now. */
export const isBusy = (s: State, id: string) => phaseOf(s.sessions[id]) !== 'idle' || !!installing(s.jobs, id);

export function play(id: string, target?: { world?: string; server?: string }) {
  if (isBusy(get(), id)) return;
  if (get().route.page !== 'instance') showInstance(id);
  void attempt(xl.launch(id, target));
}
export const stop = (id: string) => void attempt(xl.stop(id));

export const serverPhase = (session: ServerSession | undefined) => session?.phase ?? 'ended';
/** Shows a server and remembers that it was opened, unless it already was and this only goes to another tab. */
export function showServer(id: string, tab?: ServerTab) {
  const { route } = get();
  go({ page: 'servers', id, tab });
  if (route.page === 'servers' && route.id === id) return;
  const lastOpened = Date.now();
  set((s) => ({ servers: s.servers.map((x) => (x.id === id ? { ...x, lastOpened } : x)) }));
  // As with instances, failing to save it is nothing to bother anyone with.
  xl.markServerOpened(id).catch(() => {});
}

/** Copies an instance and opens the copy. */
export async function fork(id: string, worlds: boolean) {
  if (get().forking) return;
  set({ forking: id });
  const copy = await attempt(xl.duplicateInstance(id, worlds));
  set({ forking: undefined });
  if (copy) go({ page: 'instance', id: copy.id, tab: 'Options' });
}

export function dismissSession(id: string) {
  set((s) => {
    const { [id]: _gone, ...sessions } = s.sessions;
    return { sessions };
  });
}

export async function importPack(path?: string) {
  const instance = await attempt(xl.importPack(path));
  if (instance) toast(`${instance.name} is ready to play.`);
}

function current(): string {
  const { route } = get();
  return route.page === 'instance' ? route.id : (nextInstance(get())?.id ?? '');
}

/** Saves what is being typed. Fields do that when they lose the focus, which doesn't happen when their page goes away. */
export function leaveField() {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

function command(name: Command) {
  if (name === 'about') return openDialog('about');
  if (!get().settings.onboarded) return;
  // The palette gives the focus back when it closes, so it has to find it where it was.
  if (name !== 'palette') leaveField();
  closeDialog();
  switch (name) {
    case 'library': return go({ page: 'library' });
    case 'world': return showWorld();
    case 'grid': return showGrid();
    case 'discover': return go({ page: 'discover' });
    case 'servers': return go({ page: 'servers' });
    case 'settings': return go({ page: 'settings' });
    case 'previous-tab': return stepTab(-1);
    case 'next-tab': return stepTab(1);
    case 'new': return go({ page: newPage(get().route) });
    case 'new-instance': return go({ page: 'new' });
    case 'new-server': return go({ page: 'new-server' });
    case 'palette': return openPalette(!get().palette);
    case 'play': return current() ? play(current()) : undefined;
    case 'stop': return current() ? stop(current()) : undefined;
  }
}

const logListeners = new Set<(id: string, lines: LogLine[]) => void>();
export function onLog(listener: (id: string, lines: LogLine[]) => void) {
  logListeners.add(listener);
  return () => void logListeners.delete(listener);
}

export async function start() {
  xl.on((name, payload) => {
    switch (name) {
      case 'instances': return set({ instances: payload as Instance[] });
      case 'settings': return set({ settings: payload as Settings });
      case 'accounts': return set({ accounts: payload as Snapshot['accounts'] });
      case 'gameDir': {
        const { path, label } = payload as { path: string; label: string };
        return set({ gameDir: path, gameDirLabel: label });
      }
      case 'session': {
        const session = payload as Session;
        const before = get().sessions[session.instanceId]?.phase;
        set((s) => ({ sessions: { ...s.sessions, [session.instanceId]: session } }));
        if (session.phase === 'running' && before !== 'running' && get().settings.openConsole) {
          leaveField();
          go({ page: 'instance', id: session.instanceId, tab: 'Console' });
        }
        return;
      }
      case 'servers': return set({ servers: payload as Server[] });
      case 'serverSession': {
        const session = payload as ServerSession;
        const before = get().serverSessions[session.serverId]?.phase;
        set((s) => ({ serverSessions: { ...s.serverSessions, [session.serverId]: session } }));
        // Whoever is looking at it sees this on the page.
        const { route } = get();
        const name = get().servers.find((s) => s.id === session.serverId)?.name;
        if (route.page === 'servers' || !name || before === session.phase) return;
        const open = { label: 'Show server', run: async () => showServer(session.serverId) };
        if (session.phase === 'running') toast(`${name} is ready.`, false, open);
        if (session.phase === 'ended' && session.error) toast(`${name}: ${session.error}`, true, open);
        return;
      }
      case 'job': {
        const job = payload as Job;
        if (job.state === 'failed' && job.error) toast(`${job.title}: ${job.error}`, true);
        return set((s) => ({ jobs: { ...s.jobs, [job.id]: job } }));
      }
      case 'log': {
        const { id, lines } = payload as { id: string; lines: LogLine[] };
        return logListeners.forEach((listener) => listener(id, lines));
      }
      case 'command': return command(payload as Command);
    }
  });
  const { sessions, serverSessions, jobs, ...rest } = await xl.snapshot();
  set({
    ...rest,
    sessions: Object.fromEntries(sessions.map((s) => [s.instanceId, s])),
    serverSessions: Object.fromEntries(serverSessions.map((s) => [s.serverId, s])),
    jobs: Object.fromEntries(jobs.map((j) => [j.id, j])),
    ready: true,
  });
}
