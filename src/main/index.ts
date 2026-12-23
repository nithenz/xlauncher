import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, ipcMain, Menu, nativeTheme, net, protocol, safeStorage, screen, Tray } from 'electron';
import type { Api, Command, Events, Settings } from '@shared/types';
import { API_METHODS, EVENTS } from '@shared/types';
import { Control } from './control';
import { joinInside, plainName, readJson, writeJson } from './core/files';
import { gameDir } from './core/instances';
import { setUserAgent } from './core/modrinth';
import { glyphIcon } from './face';
import { Service } from './service';

const mac = process.platform === 'darwin';
const devUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;

app.setName('XLauncher');
// A development run keeps its own library, so it can't disturb the installed app.
app.setPath('userData', process.env.XLAUNCHER_DATA ?? join(app.getPath('appData'), app.isPackaged ? 'XLauncher' : 'XLauncher Dev'));
setUserAgent(`XLauncher/${app.getVersion()}`);

// xl://app is the launcher's own page, xl://shots the screenshots in its instances.
protocol.registerSchemesAsPrivileged([{ scheme: 'xl', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const pages = join(import.meta.dirname, '../renderer');

async function serve(request: Request): Promise<Response> {
  try {
    const { host, pathname } = new URL(request.url);
    const [, first = '', second = ''] = pathname.split('/').map(decodeURIComponent);
    const file =
      host === 'app' ? joinInside(pages, decodeURIComponent(pathname.slice(1)))
      : host === 'shots' ? join(gameDir(plainName(first)), 'screenshots', plainName(second))
      : undefined;
    if (file) return await net.fetch(pathToFileURL(file).href);
  } catch {
    // Falls through to "not found".
  }
  return new Response(null, { status: 404 });
}

let window: BrowserWindow | undefined;
let tray: Tray | undefined;
let service: Service;
let quitting = false;
let waitingFile: string | undefined;

/** Lets xlmc and other programs on this computer call the launcher. */
const control = new Control({
  dir: app.getPath('userData'),
  version: app.getVersion(),
  methods: API_METHODS,
  events: EVENTS,
  call: (method, args) => (service.program[method as keyof Api] as (...a: unknown[]) => Promise<unknown>)(...args),
});

const emit = <K extends keyof Events>(name: K, payload: Events[K]) => {
  if (window && !window.isDestroyed()) window.webContents.send('xl:event', name, payload);
  control.emit(name, payload);
};
const command = (name: Command) => () => {
  showWindow();
  emit('command', name);
};

const isLight = (s: Settings) => (s.theme === 'system' ? !nativeTheme.shouldUseDarkColors : s.theme === 'light');
/** The height of .titlebar in styles.css and compact.css. The system's window buttons are placed to match. */
const titlebar = (s: Settings) => (s.compact ? 44 : 52);
const windowButtons = (s: Settings) => ({ x: 20, y: (titlebar(s) - 14) / 2 });
const overlay = (s: Settings) => ({
  color: isLight(s) ? '#ffffff' : '#000000',
  symbolColor: isLight(s) ? '#0a0a0a' : '#ededed',
  height: titlebar(s) - 1,
});

function showWindow() {
  if (!window) return createWindow();
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

const boundsFile = () => join(app.getPath('userData'), 'window.json');

async function createWindow() {
  const saved = await readJson<Electron.Rectangle>(boundsFile());
  const onScreen = saved && screen.getAllDisplays().some(({ workArea: a }) =>
    saved.x < a.x + a.width - 80 && saved.x + saved.width > a.x + 80 && saved.y >= a.y - 20 && saved.y < a.y + a.height - 60);
  const created = new BrowserWindow({
    width: 1280,
    height: 820,
    ...(onScreen ? saved : {}),
    minWidth: 980,
    minHeight: 660,
    show: false,
    title: 'XLauncher',
    backgroundColor: isLight(service.settings) ? '#ffffff' : '#000000',
    titleBarStyle: mac ? 'hiddenInset' : 'hidden',
    ...(mac ? { trafficLightPosition: windowButtons(service.settings) } : { titleBarOverlay: overlay(service.settings) }),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  window = created;
  created.once('ready-to-show', () => created.show());
  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  created.webContents.on('will-navigate', (event) => event.preventDefault());
  created.on('close', (event) => {
    void writeJson(boundsFile(), created.getNormalBounds()).catch(() => {});
    // With the menu bar icon on, closing the window only puts it away.
    if (!quitting && service.settings.tray) {
      event.preventDefault();
      created.hide();
    }
  });
  created.on('closed', () => {
    if (window === created) window = undefined;
  });
  await created.loadURL(devUrl ?? 'xl://app/index.html');
}

function buildMenu() {
  const go = (label: string, name: Command, accelerator?: string): Electron.MenuItemConstructorOptions => ({ label, accelerator, click: command(name) });
  const settings = go('Settings…', 'settings', 'CmdOrCtrl+,');
  const about = go('About XLauncher', 'about');
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(mac
        ? [{
            label: 'XLauncher',
            submenu: [
              about, { type: 'separator' }, settings, { type: 'separator' }, { role: 'services' }, { type: 'separator' },
              { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
            ],
          } satisfies Electron.MenuItemConstructorOptions]
        : []),
      {
        label: 'File',
        submenu: [
          go('New Instance', 'new-instance', 'CmdOrCtrl+N'),
          { type: 'separator' },
          ...(mac ? [{ role: 'close' } as const] : [settings, { type: 'separator' } as const, { role: 'quit' } as const]),
        ],
      },
      { role: 'editMenu' },
      {
        label: 'Go',
        submenu: [
          go('Library', 'library', 'CmdOrCtrl+1'), go('Discover', 'discover', 'CmdOrCtrl+2'), go('All Instances', 'grid', 'CmdOrCtrl+G'),
          { type: 'separator' }, go('Previous Tab', 'previous-tab', 'CmdOrCtrl+Alt+Left'), go('Next Tab', 'next-tab', 'CmdOrCtrl+Alt+Right'),
          { type: 'separator' }, go('Search…', 'palette', 'CmdOrCtrl+K'),
        ],
      },
      { label: 'Game', submenu: [go('Play', 'play'), go('Stop', 'stop', 'CmdOrCtrl+.')] },
      {
        label: 'View',
        submenu: [
          { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
          ...(app.isPackaged ? [] : [{ type: 'separator' } as const, { role: 'reload' } as const, { role: 'toggleDevTools' } as const]),
        ],
      },
      { role: 'windowMenu' },
      ...(mac ? [] : [{ label: 'Help', submenu: [about] }]),
    ]),
  );
}

function updateTray() {
  if (!service.settings.tray) {
    tray?.destroy();
    tray = undefined;
    return;
  }
  if (!tray) {
    const icon = glyphIcon(18, !mac && nativeTheme.shouldUseDarkColors);
    if (mac) icon.setTemplateImage(true);
    tray = new Tray(icon);
    tray.setToolTip('XLauncher');
    if (!mac) tray.on('click', showWindow);
  }
  const playing = service.playing.length;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: playing ? `${playing} game${playing === 1 ? '' : 's'} running` : 'No game running', enabled: false },
      { type: 'separator' },
      { label: 'Open XLauncher', click: showWindow },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
}

function openPack(path: string) {
  if (!window) return void (waitingFile = path);
  showWindow();
  void service.api.importPack(path).catch(() => {});
}
const packIn = (args: string[]) => args.find((a) => /\.mrpack$/i.test(a));

async function main() {
  service = new Service(
    emit,
    () => window,
    (settings) => {
      nativeTheme.themeSource = settings.theme;
      window?.setBackgroundColor(isLight(settings) ? '#ffffff' : '#000000');
      if (mac) window?.setWindowButtonPosition(windowButtons(settings));
      else window?.setTitleBarOverlay(overlay(settings));
      updateTray();
    },
    updateTray,
    import.meta.env.MAIN_VITE_AZURE_CLIENT_ID ?? '',
    {
      available: () => safeStorage.isEncryptionAvailable(),
      lock: (text) => safeStorage.encryptString(text).toString('base64'),
      unlock: (text) => safeStorage.decryptString(Buffer.from(text, 'base64')),
    },
  );
  await app.whenReady();
  await service.start();

  protocol.handle('xl', serve);

  ipcMain.handle('xl:call', async (event, method: string, args: unknown[]) => {
    // Only the launcher's own page may call in, and only the methods it is meant to have.
    if (event.senderFrame !== window?.webContents.mainFrame || !(API_METHODS as string[]).includes(method)) return { error: 'Not allowed' };
    try {
      const call = service.api[method as keyof typeof service.api] as (...a: unknown[]) => Promise<unknown>;
      return { value: await call(...args) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  });

  // The launcher itself works without it, so it starts either way.
  await control.start().catch((error: unknown) => console.error("Couldn't open the control socket:", error));

  nativeTheme.on('updated', () => {
    if (!mac) window?.setTitleBarOverlay(overlay(service.settings));
  });
  buildMenu();
  await createWindow();
  if (waitingFile) openPack(waitingFile);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  waitingFile = packIn(process.argv);
  app.on('second-instance', (_event, args) => {
    showWindow();
    const pack = packIn(args);
    if (pack) openPack(pack);
  });
  app.on('open-file', (event, path) => {
    event.preventDefault();
    openPack(path);
  });
  app.on('activate', () => service && void showWindow());
  app.on('window-all-closed', () => {
    if (!mac && !service.settings.tray && !service.playing.length) app.quit();
  });
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('will-quit', (event) => {
    if (!service) return;
    event.preventDefault();
    void Promise.allSettled([service.dispose(), control.stop()]).finally(() => app.exit());
  });
  void main();
}
