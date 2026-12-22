import { useEffect, useState } from 'react';
import type { Runtime, Settings as SettingsType } from '@shared/types';
import { xl } from '../api';
import { attempt, saveSettings, toast, useStore } from '../store';
import { Face, Memory, Segmented, SignIn, Switch, WindowSizeSelect } from '../ui';

const K = '#000', W = '#fff', k = '#ededed', w = '#0a0a0a';
const THEMES: [SettingsType['theme'], string, string, string, string, string][] = [
  ['system', 'System', K, k, W, w], ['light', 'Light', W, w, W, W], ['dark', 'Dark', K, k, K, K],
];
const ACCENTS: [SettingsType['accent'], string, string, string][] = [
  ['mono', 'Black and white', 'var(--inv)', 'var(--inv)'], ['lime', 'Lime', '#c6f24e', '#3d6b00'],
  ['orange', 'Orange', '#ff8a3d', '#b84a00'], ['blue', 'Blue', '#6aa5ff', '#0b57d0'],
];

export function Settings() {
  const { settings, accounts, instances, gameDirLabel, platform, version } = useStore();
  const [signingIn, setSigningIn] = useState(false);
  const [runtimes, setRuntimes] = useState<Runtime[]>();
  const [jvm, setJvm] = useState(settings.jvmArgs);
  const reload = () => void attempt(xl.runtimes()).then((r) => r && setRuntimes(r));
  useEffect(reload, []);
  const light = document.documentElement.dataset.theme === 'light';
  const bar = platform === 'darwin' ? 'menu bar' : 'tray';

  const usedBy = (r: Runtime) => {
    const newest = runtimes?.find((x) => x.managed && x.major === r.major)?.id === r.id;
    const n = instances.filter((i) => i.java === r.id || (i.java === 'auto' && newest && i.javaMajor === r.major)).length;
    return n === 1 ? '1 instance' : `${n} instances`;
  };
  const toggles: [keyof SettingsType, string][] = [
    ['checkFiles', 'Check game files before launch'], ['tray', `Keep XLauncher in the ${bar}`], ['openConsole', 'Open the console'],
    ['pauseDownloads', 'Pause downloads while playing'], ['hideWhilePlaying', 'Hide this window while playing'],
  ];

  return (
    <main className="page scroll" style={{ display: 'block' }}>
      <div style={{ display: 'flex', minHeight: '100%' }}>
        <div className="settings-left">
          <h1>Settings</h1>
          <section>
            <h2>Theme</h2>
            <div className="themes" role="group" aria-label="Theme">
              {THEMES.map(([id, label, a, b, c, d]) => (
                <button key={id} type="button" aria-pressed={settings.theme === id} onClick={() => saveSettings({ theme: id })}>
                  <span className="swatch" aria-hidden="true">
                    <span style={{ background: a }}><i style={{ background: b }} /></span>
                    <span style={{ background: c }}><i style={{ background: d }} /></span>
                  </span>
                  <span>{label}</span>
                </button>
              ))}
            </div>
            <div className="pair">
              <span id="accent">Accent</span>
              <div className="accents" role="group" aria-labelledby="accent">
                {ACCENTS.map(([id, label, dark, bright]) => (
                  <button key={id} type="button" aria-label={label} title={label} aria-pressed={settings.accent === id} onClick={() => saveSettings({ accent: id })}>
                    <span style={{ background: light ? bright : dark }} />
                  </button>
                ))}
              </div>
            </div>
            <div className="pair">
              <span>Corners</span>
              <Segmented label="Corners" className="small" value={settings.corners} onChange={(corners) => saveSettings({ corners })}
                options={[{ value: 'squared', label: 'Squared' }, { value: 'rounded', label: 'Rounded' }]} />
            </div>
            <div className="pair">
              <span>Compact interface</span>
              <Switch label="Compact interface" on={settings.compact} onChange={(compact) => saveSettings({ compact })} />
            </div>
            <div className="pair">
              <span>Bottom bar</span>
              <Switch label="Bottom bar" on={settings.statusBar} onChange={(statusBar) => saveSettings({ statusBar })} />
            </div>
          </section>
          <section>
            <h2>Accounts</h2>
            <div>
              {accounts.map((a) => (
                <div key={a.id} className="person">
                  <Face account={a} size={36} />
                  <div className="grow"><p className="clip">{a.name}</p><p>Microsoft account{a.active ? ', in use' : ''}</p></div>
                  {!a.active && <button type="button" className="btn" onClick={() => void attempt(xl.switchAccount(a.id))}>Switch</button>}
                  <button type="button" className="btn" onClick={() => void attempt(xl.signOut(a.id))}>Sign out</button>
                </div>
              ))}
              {!accounts.length && !signingIn && <p className="mid">Without an account Minecraft runs in demo mode.</p>}
            </div>
            {signingIn ? (
              <SignIn onDone={() => setSigningIn(false)}><button type="button" className="btn" onClick={() => setSigningIn(false)}>Cancel</button></SignIn>
            ) : (
              <button type="button" className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => setSigningIn(true)}>Add account</button>
            )}
          </section>
          <p className="dim fine" style={{ marginTop: 'auto' }}>XLauncher {version}. Not affiliated with Mojang or Microsoft.</p>
        </div>

        <div className="settings-right">
          <section>
            <div className="pair">
              <h2>Java runtimes</h2>
              <button type="button" className="btn" onClick={() => void attempt(xl.addRuntime()).then((r) => {
                if (!r) return;
                toast(`Java ${r.major} (${r.build}) is ready to use.`);
                reload();
              })}>Add runtime</button>
            </div>
            {runtimes?.length ? (
              <table className="table">
                <thead><tr>
                  <th scope="col" style={{ width: '18%' }}>Runtime</th><th scope="col" style={{ width: '24%' }}>Build</th><th scope="col">Installed by</th>
                  <th scope="col" style={{ width: '20%' }}>Used by</th><th scope="col" style={{ width: 80 }}><span className="sr">Remove</span></th>
                </tr></thead>
                <tbody>
                  {runtimes.map((r) => (
                    <tr key={r.id}>
                      <th scope="row">Java {r.major}</th>
                      <td className="mono clip" title={r.build}>{r.build}</td>
                      <td className="clip" title={r.path}>{r.managed ? 'XLauncher' : 'You, from a folder'}{r.arch !== 'arm64' && platform === 'darwin' ? ', Intel' : ''}</td>
                      <td>{usedBy(r)}</td>
                      <td className="end"><button type="button" className="quiet tiny" aria-label={`Remove Java ${r.major}`} onClick={() => void attempt(xl.removeRuntime(r.id)).then(reload)}>Remove</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : runtimes && <p className="mid">None yet. The right one is downloaded when you first play a version.</p>}
          </section>
          <section><Memory id="set-ram" label="Memory for new instances" heading value={settings.ram} onChange={(ram) => saveSettings({ ram })} /></section>
          <section>
            <h2><label htmlFor="set-jvm">JVM arguments</label></h2>
            <input id="set-jvm" className="field mono fine" spellCheck={false} placeholder="Leave empty for Minecraft's own settings" value={jvm}
              onChange={(e) => setJvm(e.target.value)} onBlur={() => jvm !== settings.jvmArgs && saveSettings({ jvmArgs: jvm.trim() })} />
          </section>
          <section>
            <h2><label htmlFor="set-size">Game window</label></h2>
            <WindowSizeSelect id="set-size" value={settings.window} onChange={(window) => saveSettings({ window })} />
          </section>
          <section>
            <h2>When a game starts</h2>
            <div>
              {toggles.map(([key, label]) => (
                <div key={key} className="toggle"><span>{label}</span><Switch label={label} on={!!settings[key]} onChange={(on) => saveSettings({ [key]: on })} /></div>
              ))}
            </div>
          </section>
          <section>
            <h2>Game folder</h2>
            <div className="pair">
              <span className="mono clip selectable fine" title={gameDirLabel}>{gameDirLabel}</span>
              <button type="button" className="btn" onClick={() => void attempt(xl.chooseGameDir())}>Change</button>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
