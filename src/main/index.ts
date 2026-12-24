import os from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, protocol, safeStorage, screen, shell, Tray } from 'electron';
import type { Api, Command, Events, Settings } from '@shared/types';
import { API_METHODS, EVENTS } from '@shared/types';
import { askToLeave, Control, gone, Taken } from './control';
import { joinInside, plainName, readJson, writeJson } from './core/files';
import { gameDir } from './core/instances';
import { setUserAgent } from './core/modrinth';
import { drawFace, glyphIcon } from './face';
import { BUILD_FILE, fingerprint } from './fingerprint';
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
/** From when the window can be shown. Until then the launcher is still finding out whether it may start at all. */
let started = false;
let nowReady = () => {};
/** Settles when the service has read its files. */
const ready = new Promise<void>((done) => (nowReady = done));

/** Lets xlmc and other programs on this computer call the launcher. */
const control = new Control({
  dir: app.getPath('userData'),
  version: app.getVersion(),
  window: true,
  methods: API_METHODS,
  events: EVENTS,
  // The socket is open before the files are read, so that no other launcher starts on them in between.
  call: async (method, args) => {
    await ready;
    return (service.program[method as keyof Api] as (...a: unknown[]) => Promise<unknown>)(...args);
  },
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
  if (!started) return;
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
          go('Library', 'library', 'CmdOrCtrl+1'), go('Discover', 'discover', 'CmdOrCtrl+2'), go('Studio', 'studio', 'CmdOrCtrl+3'),
          go('All Instances', 'grid', 'CmdOrCtrl+G'),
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

const SYSTEMS: Partial<Record<NodeJS.Platform, string>> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

/** What identifies this build. A development build also names its native code, committed or not. */
async function readBuild(): Promise<{ label: string; facts: [string, string][] }> {
  const out = join(import.meta.dirname, '..');
  const info = await readJson<{ label: string; commit?: string }>(join(out, BUILD_FILE));
  const facts: [string, string][] = info?.commit ? [['Commit', info.commit]] : [];
  if (!app.isPackaged) {
    const native = await fingerprint(out);
    const built = new Date(native.built).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    facts.push(['Native build', `${native.id}, ${built}`]);
  }
  return { label: info?.label ?? app.getVersion(), facts };
}

async function describe(): Promise<{ label: string; about: [string, string][] }> {
  const build = await readBuild().catch(() => ({ label: app.getVersion(), facts: [] }));
  return {
    label: build.label,
    about: [
      ['Version', app.getVersion()],
      ...build.facts,
      ['Build', app.isPackaged ? 'Installed app' : 'Development'],
      ['Electron', process.versions.electron],
      ['Chromium', process.versions.chrome],
      ['Node.js', process.versions.node],
      // An Intel build on Apple silicon works, but slowly, and is easy to install by mistake.
      ['System', `${SYSTEMS[process.platform] ?? process.platform} ${process.getSystemVersion()} · ${process.arch}${app.runningUnderARM64Translation ? ' on an ARM computer' : ''}`],
      ['Memory', `${Math.round(os.totalmem() / 1024 ** 3)} GB`],
    ],
  };
}

/**
 * Makes this the launcher that works on the data folder. The one that xlmc runs without a window
 * makes way for it, once it is done with what it is doing. Resolves to whether to go on starting.
 */
async function claim(): Promise<boolean> {
  for (;;) {
    try {
      await control.start();
      return true;
    } catch (error) {
      if (!(error instanceof Taken)) {
        // The launcher itself works without the socket, so it starts either way.
        console.error("Couldn't open the control socket:", error);
        return true;
      }
      const { endpoint } = error;
      if (endpoint.window !== false) {
        // A copy that is just closing is gone in a moment.
        if (await gone(endpoint, 3000)) continue;
        dialog.showErrorBox('XLauncher is already open', `Another XLauncher is using the data in ${app.getPath('userData')}.`);
        return false;
      }
      const { left, busy } = await askToLeave(endpoint);
      if (left) {
        if (await gone(endpoint)) continue;
        dialog.showErrorBox('XLauncher is still running in the background', `It was asked to stop and didn't. End process ${endpoint.pid}, then open XLauncher again.`);
        return false;
      }
      const { response } = await dialog.showMessageBox({
        type: 'info',
        message: 'XLauncher is busy in the background',
        detail: `${busy.join('\n')}\n\nxlmc started that without this window. XLauncher can open when it is done.`,
        buttons: ['Try Again', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
      });
      if (response !== 0) return false;
    }
  }
}

async function main() {
  service = new Service({
    dir: app.getPath('userData'),
    version: app.getVersion(),
    clientId: import.meta.env.MAIN_VITE_AZURE_CLIENT_ID ?? '',
    vault: {
      available: () => safeStorage.isEncryptionAvailable(),
      lock: (text) => safeStorage.encryptString(text).toString('base64'),
      unlock: (text) => safeStorage.decryptString(Buffer.from(text, 'base64')),
    },
    describe,
    drawFace,
    emit,
    settingsChanged: (settings) => {
      nativeTheme.themeSource = settings.theme;
      window?.setBackgroundColor(isLight(settings) ? '#ffffff' : '#000000');
      if (mac) window?.setWindowButtonPosition(windowButtons(settings));
      else window?.setTitleBarOverlay(overlay(settings));
      updateTray();
    },
    activityChanged: updateTray,
    person: {
      names: false,
      ask: async (text, detail, button) => {
        const options = { type: 'warning' as const, message: text, detail, buttons: [button, 'Cancel'], defaultId: 1, cancelId: 1 };
        const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
        return response === 0;
      },
      pick: async (options) => {
        const { filePaths } = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
        return filePaths;
      },
      save: async (options) => {
        const { filePath } = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
        return filePath || undefined;
      },
    },
    open: async (path) => {
      const problem = await shell.openPath(path);
      if (problem) throw new Error(problem);
    },
    reveal: async (path) => shell.showItemInFolder(path),
    browse: (url) => shell.openExternal(url),
    copy: async (text) => clipboard.writeText(text),
    hideWindow: () => window?.hide(),
    showWindow: () => window?.show(),
  });
  await app.whenReady();
  if (!(await claim())) return app.quit();
  await service.start();
  nowReady();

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

  nativeTheme.on('updated', () => {
    if (!mac) window?.setTitleBarOverlay(overlay(service.settings));
  });
  buildMenu();
  started = true;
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
