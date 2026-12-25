import { create } from 'zustand';
import { sortInstances } from '@shared/sort';
import { runWith } from '@shared/studio';
import type {
  Command, ContentKind, Instance, Job, LogLine, Session, Settings, Snapshot, StudioBuild, StudioOutcome, StudioProject, StudioRun, StudioRunEvent,
} from '@shared/types';
import { message, xl } from './api';

export type Tab = 'Details' | 'Mods' | 'Worlds' | 'Screenshots' | 'Console' | 'Options' | 'Libraries' | 'Paths';
export type Route =
  | { page: 'library' }
  | { page: 'instance'; id: string; tab: Tab }
  /** With an instance to install to, and what to look for. */
  | { page: 'discover'; target?: string; kind?: ContentKind }
  | { page: 'studio' }
  /** With the part to bring into view, when something sent the person here for it. */
  | { page: 'settings'; show?: 'ai' }
  | { page: 'new' };

/** The tabs in the title bar, in order. Settings is no tab: it is a page of its own, behind the gear. */
export const TABS = [['library', 'Library'], ['discover', 'Discover'], ['studio', 'Studio']] as const;
export const tabOf = ({ page }: Route) => (page === 'instance' || page === 'new' ? 'library' : page);

/** What is open on top of the page. Forking has the instance it is about. */
export type Dialog = 'about' | { fork: string };

/** How the last build or try of a Studio project went. It isn't kept when the launcher closes. */
export interface StudioResult {
  /** Left out when it never got as far as building. */
  build?: StudioBuild;
  outcome?: StudioOutcome;
  log: LogLine[];
  /** Why it couldn't be done at all, when it couldn't. */
  error?: string;
}

/** A link in a toast. */
export interface ToastAction {
  label: string;
  run: () => Promise<void>;
}

interface State extends Omit<Snapshot, 'sessions' | 'jobs'> {
  ready: boolean;
  sessions: Record<string, Session>;
  jobs: Record<string, Job>;
  route: Route;
  /** Where New instance was opened from. */
  back: Route;
  /** The instance picked in the library, or empty for none. Then the library shows the overview. */
  selected: string;
  palette: boolean;
  dialog?: Dialog;
  /** The instance that is being forked. */
  forking?: string;
  toasts: { id: number; text: string; bad: boolean; action?: ToastAction }[];
  /** The mods that are being made in Studio, and the one that is picked there. */
  studio: StudioProject[];
  studioSelected: string;
  /** What is being done with a project right now, by its id. */
  studioBusy: Record<string, 'building' | 'trying'>;
  studioResults: Record<string, StudioResult>;
  /** What the AI is doing for a project, or what it did last, by the project's id. */
  studioRuns: Record<string, StudioRun>;
  /** What the AI is writing right now. It isn't known yet whether that is a remark on the way or its answer. */
  studioSaying: Record<string, string>;
  /** Which of the two a project's page shows: what the AI did, or how the last build or try went. The newer one, until the other is picked. */
  studioShown: Record<string, 'ai' | 'build'>;
  /** Which view of a mod Studio shows: the one where it is described, or the one where its items, blocks, recipes and textures are. */
  studioView: 'prompt' | 'visual';
}

export const useStore = create<State>(() => ({
  ready: false,
  instances: [],
  settings: {} as Settings,
  accounts: [],
  sessions: {},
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
  studio: [],
  studioSelected: '',
  studioBusy: {},
  studioResults: {},
  studioRuns: {},
  studioSaying: {},
  studioShown: {},
  studioView: 'prompt',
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

export const go = (route: Route) => set((s) => ({ route, back: s.route.page === 'new' ? s.back : s.route, palette: false }));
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
export const nextInstance = (s: State): Instance | undefined => selectedInstance(s) ?? sortInstances(s.instances, 'played')[0];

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

/** Copies an instance and opens the copy. */
export async function fork(id: string, worlds: boolean) {
  if (get().forking) return;
  set({ forking: id });
  const copy = await attempt(xl.duplicateInstance(id, worlds));
  set({ forking: undefined });
  if (copy) go({ page: 'instance', id: copy.id, tab: 'Options' });
}

/** The project that is picked in Studio, or else the newest one. */
export const studioProject = (s: State): StudioProject | undefined => s.studio.find((p) => p.id === s.studioSelected) ?? s.studio[0];

/** Builds a Studio project, and also tries it in the game when asked to. How it went is kept for its page to show. */
export async function runStudio(id: string, doing: 'building' | 'trying') {
  if (get().studioBusy[id]) return;
  const done = (result?: StudioResult) => set((s) => {
    const { [id]: _over, ...studioBusy } = s.studioBusy;
    return { studioBusy, studioResults: result ? { ...s.studioResults, [id]: result } : s.studioResults };
  });
  set((s) => ({ studioBusy: { ...s.studioBusy, [id]: doing }, studioShown: { ...s.studioShown, [id]: 'build' } }));
  try {
    // A person who tries a mod wants to see it, so the game stays open.
    done(doing === 'trying' ? await xl.testStudioProject(id, { keep: true }) : { build: await xl.buildStudioProject(id), log: [] });
  } catch (error) {
    done({ log: [], error: message(error) });
  }
}

/** Whether the AI is working on a project right now. */
export const studioWorking = (id: string) => (s: State) => s.studioRuns[id]?.state === 'running';

/** Asks the AI to make or change a project. Says whether it started: how it goes arrives by itself. */
export async function askStudio(id: string, prompt: string): Promise<boolean> {
  const run = await attempt(xl.startStudioRun(id, prompt));
  if (!run) return false;
  // Its first event may be here already, and more of them. Then that is the newer one.
  if (get().studioRuns[id]?.id !== run.id) showRun(run);
  return true;
}

export const stopStudioAsk = (id: string) => void attempt(xl.stopStudioRun(id));

const asked = new Set<string>();
/** Gets what the AI is doing for a project, or what it did last, when this window doesn't know. Again is for when what it knows is old. */
export async function loadStudioRun(id: string, again = false) {
  if (asked.has(id) || (!again && get().studioRuns[id])) return;
  asked.add(id);
  const run = await xl.studioRun(id).catch(() => null);
  asked.delete(id);
  const known = get().studioRuns[id];
  // One that began while this was asked for is the newer one.
  if (run && !(known?.state === 'running' && known.id !== run.id)) showRun(run);
}

/** Takes a whole run. One that is going on has the page show it. */
function showRun(run: StudioRun, show = run.state === 'running') {
  set((s) => {
    const { [run.projectId]: _said, ...studioSaying } = s.studioSaying;
    return {
      studioRuns: { ...s.studioRuns, [run.projectId]: run },
      studioSaying,
      studioShown: show ? { ...s.studioShown, [run.projectId]: 'ai' } : s.studioShown,
    };
  });
}

function onStudioRun(event: StudioRunEvent) {
  const { projectId: id } = event;
  if (event.type === 'run') return showRun(event.run, event.run.state === 'running' && get().studioRuns[id]?.id !== event.run.id);
  const run = get().studioRuns[id];
  // A part of a run this window hasn't seen the start of, as it was opened later. The whole of it is asked for.
  if (run?.id !== event.runId) return void loadStudioRun(id, true);
  if (event.type === 'text') return set((s) => ({ studioSaying: { ...s.studioSaying, [id]: event.text } }));
  set((s) => ({ studioRuns: { ...s.studioRuns, [id]: runWith(run, event) } }));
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
    case 'studio': return go({ page: 'studio' });
    case 'settings': return go({ page: 'settings' });
    case 'previous-tab': return stepTab(-1);
    case 'next-tab': return stepTab(1);
    case 'new-instance': return go({ page: 'new' });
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
        // A game the AI starts to try a mod is its own business: the page stays where it is.
        const tried = get().studio.some((p) => p.instanceId === session.instanceId && get().studioRuns[p.id]?.state === 'running');
        if (session.phase === 'running' && before !== 'running' && get().settings.openConsole && !tried) {
          leaveField();
          go({ page: 'instance', id: session.instanceId, tab: 'Console' });
        }
        return;
      }
      case 'job': {
        const job = payload as Job;
        // A build that failed says so on the project's own page.
        if (job.state === 'failed' && job.error && !job.studioId) toast(`${job.title}: ${job.error}`, true);
        return set((s) => ({ jobs: { ...s.jobs, [job.id]: job } }));
      }
      case 'studio': return set({ studio: payload as StudioProject[] });
      case 'studioRun': return onStudioRun(payload as StudioRunEvent);
      case 'log': {
        const { instanceId, lines } = payload as { instanceId: string; lines: LogLine[] };
        return logListeners.forEach((listener) => listener(instanceId, lines));
      }
      case 'command': return command(payload as Command);
    }
  });
  const [{ sessions, jobs, ...rest }, studio] = await Promise.all([xl.snapshot(), xl.studioProjects().catch(() => [])]);
  set({
    ...rest,
    studio,
    sessions: Object.fromEntries(sessions.map((s) => [s.instanceId, s])),
    jobs: Object.fromEntries(jobs.map((j) => [j.id, j])),
    ready: true,
  });
}
