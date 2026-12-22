import { useEffect, useSyncExternalStore } from 'react';
import { xl } from './api';
import { sceneColor } from './chunk';
import { dismiss, go, importPack, openPalette, play, selectedInstance, useStore } from './store';
import { Face, Glyph, Key } from './ui';
import { About } from './views/About';
import { Discover } from './views/Discover';
import { InstancePage } from './views/Instance';
import { Library } from './views/Library';
import { NewInstance } from './views/NewInstance';
import { Palette } from './views/Palette';
import { Settings } from './views/Settings';
import { StatusBar } from './views/StatusBar';
import { Welcome } from './views/Welcome';

const lightQuery = matchMedia('(prefers-color-scheme: light)');
const watchLight = (changed: () => void) => {
  lightQuery.addEventListener('change', changed);
  return () => lightQuery.removeEventListener('change', changed);
};

export function App() {
  const { ready, settings, route, instances, palette, aboutOpen, platform } = useStore();
  const systemLight = useSyncExternalStore(watchLight, () => lightQuery.matches);
  const light = settings.theme === 'light' || (settings.theme === 'system' && systemLight);
  const selected = useStore(selectedInstance);
  const shown = route.page === 'instance' ? instances.find((i) => i.id === route.id) : undefined;

  // Set while rendering, so nothing is ever painted in the old theme.
  Object.assign(document.documentElement.dataset, {
    theme: light ? 'light' : 'dark', accent: settings.accent, corners: settings.corners,
    density: settings.compact ? 'compact' : 'default',
  });
  document.documentElement.style.setProperty('--world', sceneColor((shown ?? selected)?.scene ?? 'meadow'));

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      // Enter plays the selected world when nothing else wants the key.
      const idle = e.target === document.body && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat;
      const s = useStore.getState();
      if (e.key !== 'Enter' || !idle || s.palette || s.aboutOpen || !s.settings.onboarded) return;
      const id = s.route.page === 'instance' ? s.route.id : s.route.page === 'library' && s.settings.view === 'world' ? selectedInstance(s)?.id : undefined;
      if (id) play(id);
    };
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      const file = e.dataTransfer?.files[0];
      if (file && useStore.getState().settings.onboarded) void importPack(xl.pathFor(file));
    };
    window.addEventListener('keydown', key);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);

  if (!ready) return null;
  const frame = `app ${platform === 'darwin' ? 'mac' : ''}`;
  if (!settings.onboarded) return <div className={frame}><Welcome />{aboutOpen && <About />}<Toasts /></div>;
  return (
    <div className={frame}>
      <Titlebar />
      {route.page === 'discover' ? <Discover key={route.target} target={route.target} />
        : route.page === 'settings' ? <Settings />
        : route.page === 'new' ? <NewInstance />
        : shown && route.page === 'instance' ? <InstancePage key={shown.id} instance={shown} tab={route.tab} />
        : <Library />}
      {settings.statusBar && <StatusBar />}
      {palette && <Palette />}
      {aboutOpen && <About />}
      <Toasts />
    </div>
  );
}

const TABS = [['library', 'Library'], ['discover', 'Discover'], ['settings', 'Settings']] as const;

function Titlebar() {
  const page = useStore((s) => s.route.page);
  const account = useStore((s) => s.accounts.find((a) => a.active));
  const active = page === 'instance' || page === 'new' ? 'library' : page;
  return (
    <header className="titlebar">
      <Glyph size={20} />
      <nav aria-label="Main">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" aria-current={id === active ? 'page' : undefined} onClick={() => go({ page: id })}>{label}</button>
        ))}
      </nav>
      <div className="grow" />
      <button type="button" className="search" onClick={() => openPalette(true)}>
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><circle cx="6" cy="6" r="4.25" /><path d="M9.2 9.2 13 13" /></svg>
        <span className="grow clip">Search or run a command</span>
        <Key of="K" />
      </button>
      <button type="button" className="who" onClick={() => go({ page: 'settings' })}>
        <Face account={account} size={22} />
        <span className="clip">{account?.name ?? 'Sign in'}</span>
      </button>
    </header>
  );
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" role="status">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.bad ? 'failed' : ''}`}><span className="grow selectable">{t.text}</span><button type="button" aria-label="Dismiss" onClick={() => dismiss(t.id)}>✕</button></div>
      ))}
    </div>
  );
}
