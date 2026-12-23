import { useEffect, useSyncExternalStore } from 'react';
import { xl } from './api';
import { sceneColor } from './chunk';
import { attempt, dismiss, go, importPack, leaveField, nextInstance, openLibrary, openPalette, selectedInstance, tabOf, TABS, useStore } from './store';
import { lightDark, lookOf } from './themes';
import { Face, Glyph, Key, SettingsIcon } from './ui';
import { About } from './views/About';
import { Discover } from './views/Discover';
import { ForkDialog } from './views/ForkDialog';
import { InstancePage } from './views/Instance';
import { Library } from './views/Library';
import { NewInstance } from './views/NewInstance';
import { NewServer } from './views/NewServer';
import { Palette } from './views/Palette';
import { ServersPage } from './views/Servers';
import { Settings } from './views/Settings';
import { StatusBar } from './views/StatusBar';
import { Welcome } from './views/Welcome';

const lightQuery = matchMedia('(prefers-color-scheme: light)');
const watchLight = (changed: () => void) => {
  lightQuery.addEventListener('change', changed);
  return () => lightQuery.removeEventListener('change', changed);
};

export function App() {
  const { ready, settings, route, instances, palette, dialog, platform } = useStore();
  const systemLight = useSyncExternalStore(watchLight, () => lightQuery.matches);
  const light = settings.theme === 'light' || (settings.theme === 'system' && systemLight);
  const next = useStore(nextInstance);
  const selected = useStore(selectedInstance);
  const forked = typeof dialog === 'object' ? instances.find((i) => i.id === dialog.fork) : undefined;
  const shown = route.page === 'instance' ? instances.find((i) => i.id === route.id) : undefined;

  // The colors of the instance to show, or else of the library's theme. Settings has those of the theme, so a pick there shows right away.
  const adaptive = settings.adaptiveColors;
  const look = adaptive && route.page !== 'settings' && (shown || selected) ? undefined : lookOf(settings.libraryTheme);

  // Set while rendering, so nothing is ever painted in the old theme.
  Object.assign(document.documentElement.dataset, {
    theme: light ? 'light' : 'dark', colors: adaptive ? 'adaptive' : look?.color ? 'theme' : 'none', corners: settings.corners,
    density: settings.compact ? 'compact' : 'default',
  });
  document.documentElement.style.setProperty('--world', look?.color ? lightDark(look.color) : sceneColor((shown ?? next)?.scene ?? 'meadow'));
  document.documentElement.style.setProperty('--world2', look?.light ? lightDark(look.light) : 'transparent');

  useEffect(() => {
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      const file = e.dataTransfer?.files[0];
      if (file && useStore.getState().settings.onboarded) void importPack(xl.pathFor(file));
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);

  if (!ready) return null;
  const frame = `app ${platform === 'darwin' ? 'mac' : ''}`;
  if (!settings.onboarded) return <div className={frame}><Welcome />{dialog === 'about' && <About />}<Toasts /></div>;
  return (
    <div className={frame}>
      <Titlebar />
      {route.page === 'discover' ? <Discover key={route.target} target={route.target} kind={route.kind} />
        : route.page === 'settings' ? <Settings />
        : route.page === 'new' ? <NewInstance />
        : route.page === 'new-server' ? <NewServer />
        : route.page === 'servers' ? <ServersPage id={route.id} tab={route.tab} />
        : shown && route.page === 'instance' ? <InstancePage key={shown.id} instance={shown} tab={route.tab} />
        : <Library />}
      {settings.statusBar && <StatusBar />}
      {palette && <Palette />}
      {dialog === 'about' && <About />}
      {forked && <ForkDialog instance={forked} />}
      <Toasts />
    </div>
  );
}

function Titlebar() {
  const active = useStore((s) => tabOf(s.route));
  const account = useStore((s) => s.accounts.find((a) => a.active));
  return (
    // A click with the mouse leaves no focus behind, or the page wouldn't get Enter and the arrow keys.
    <header className="titlebar" onClick={(e) => e.detail && leaveField()}>
      <button type="button" className="home" aria-label="Home" onClick={openLibrary}><Glyph size={20} /></button>
      <nav aria-label="Main">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" aria-current={id === active ? 'page' : undefined} onClick={() => (id === 'library' ? openLibrary() : go({ page: id }))}>{label}</button>
        ))}
      </nav>
      <div className="grow" />
      <button type="button" className="search" onClick={() => openPalette(true)}>
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><circle cx="6" cy="6" r="4.25" /><path d="M9.2 9.2 13 13" /></svg>
        <span className="grow clip">Search or run a command</span>
        <Key of="K" />
      </button>
      <button type="button" className="gear" aria-label="Settings" title="Settings" aria-current={active === 'settings' ? 'page' : undefined} onClick={() => go({ page: 'settings' })}>
        <SettingsIcon size={18} />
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
      {toasts.map(({ id, text, bad, action }) => (
        <div key={id} className={`toast ${bad ? 'failed' : ''}`}>
          <div className="grow">
            <span className="selectable">{text}</span>
            {action && <button type="button" className="link" onClick={() => void attempt(action.run)}>{action.label}</button>}
          </div>
          <button type="button" className="close" aria-label="Dismiss" onClick={() => dismiss(id)}>✕</button>
        </div>
      ))}
    </div>
  );
}
