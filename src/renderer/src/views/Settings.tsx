import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { JAVA_RECHECK, LIBRARY_THEMES, STUDIO_MODELS, type Instance, type Runtime, type Settings as SettingsType, type StudioKeyCheck } from '@shared/types';
import { xl } from '../api';
import { bytes } from '../format';
import { attempt, saveSettings, toast, useStore } from '../store';
import { Select, WindowSizeSelect } from '../select';
import { knownTheme, LIBRARY_LOOKS } from '../themes';
import { Chevron, Face, Memory, PathLine, Segmented, SignIn, Switch, useAdvanced, useLoad, useOpenFolder } from '../ui';

const K = '#000', W = '#fff', k = '#ededed', w = '#0a0a0a';
const THEMES: [SettingsType['theme'], string, string, string, string, string][] = [
  ['system', 'System', K, k, W, w], ['light', 'Light', W, w, W, W], ['dark', 'Dark', K, k, K, K],
];

const LIBRARY_CHOICES = LIBRARY_THEMES.map((id) => ({ value: id, label: LIBRARY_LOOKS[id].name }));

/** The list from the last visit, so the next one starts with it and not with an empty space. */
let lastRuntimes: Runtime[] | undefined;

/** The Java runtimes. The advanced view also looks through the computer for more, now and then while this page can be seen. */
function useRuntimes(advanced: boolean) {
  const [runtimes, setRuntimes] = useState(lastRuntimes);
  const [detecting, setDetecting] = useState(false);
  const show = (list?: Runtime[]) => list && setRuntimes((lastRuntimes = list));
  const reload = () => void attempt(xl.runtimes()).then(show);
  useEffect(reload, []);
  useEffect(() => {
    if (!advanced) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let open = true;
    const look = async () => {
      clearTimeout(timer);
      if (document.hidden) return;
      show(await attempt(xl.findRuntimes()));
      clearTimeout(timer);
      if (open) timer = setTimeout(look, JAVA_RECHECK);
    };
    void look();
    document.addEventListener('visibilitychange', look);
    return () => {
      open = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [advanced]);
  const detect = async () => {
    setDetecting(true);
    const list = await attempt(xl.findRuntimes(true));
    setDetecting(false);
    if (!list) return;
    const more = list.filter((r) => r.found && !runtimes?.some((x) => x.id === r.id)).length;
    toast(more ? `Found ${more} more Java ${more === 1 ? 'runtime' : 'runtimes'}.` : 'No other Java found.');
    show(list);
  };
  return [runtimes, reload, detecting, detect] as const;
}

export function Settings() {
  const { settings, accounts, instances, gameDirLabel, platform, version } = useStore();
  const [signingIn, setSigningIn] = useState(false);
  const advanced = useAdvanced();
  const openFolder = useOpenFolder();
  const [runtimes, reload, detecting, detect] = useRuntimes(advanced);
  const [allRuntimes, setAllRuntimes] = useState(false);
  const [jvm, setJvm] = useState(settings.jvmArgs);
  const [game, setGame] = useState(settings.gameArgs);
  const bar = platform === 'darwin' ? 'menu bar' : 'tray';

  const users = (r: Runtime) => {
    const newest = runtimes?.find((x) => x.managed && x.major === r.major)?.id === r.id;
    return instances.filter((i) => i.java === r.id || (i.java === 'auto' && newest && i.javaMajor === r.major));
  };
  // What else is on this computer is a detail, unless an instance runs on it.
  const listed = runtimes?.filter((r) => !r.found || advanced || users(r).length);
  const shown = allRuntimes ? listed : listed?.slice(0, 4);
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
              <label htmlFor="set-library">Library theme</label>
              <Select id="set-library" className="small" value={knownTheme(settings.libraryTheme)} choices={LIBRARY_CHOICES} onChange={(libraryTheme) => saveSettings({ libraryTheme })} />
            </div>
            <div className="pair">
              <div>
                <span>Adaptive colors</span>
                <p className="mid fine">Takes the color of the instance you select.</p>
              </div>
              <Switch label="Adaptive colors" on={settings.adaptiveColors} onChange={(adaptiveColors) => saveSettings({ adaptiveColors })} />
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
            <div className="pair">
              <span>View mode</span>
              <Segmented label="View mode" className="small" value={settings.mode} onChange={(mode) => saveSettings({ mode })}
                options={[{ value: 'default', label: 'Default' }, { value: 'advanced', label: 'Advanced' }]} />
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
          <StudioAi />
          <p className="dim fine" style={{ marginTop: 'auto' }}>XLauncher {version}. Not affiliated with Mojang or Microsoft.</p>
        </div>

        <div className="settings-right">
          <section>
            <div className="pair">
              <h2>Java runtimes</h2>
              <div className="actions">
                {advanced && <button type="button" className="btn" title="Look for Java on this computer" disabled={detecting} onClick={() => void detect()}>{detecting ? 'Looking' : 'Auto-detect'}</button>}
                <button type="button" className="btn" onClick={() => void attempt(xl.addRuntime()).then((r) => {
                  if (!r) return;
                  toast(`Java ${r.major} (${r.build}) is ready to use.`);
                  reload();
                })}>Add runtime</button>
              </div>
            </div>
            <div className="runtimes">
              {shown?.length ? (
                <div className={shown.length > 8 ? 'scroll' : undefined}>
                  <table className="table">
                    <thead><tr>
                      <th scope="col" style={{ width: '18%' }}>Runtime</th><th scope="col" style={{ width: '24%' }}>Build</th><th scope="col">Installed by</th>
                      <th scope="col" style={{ width: '20%' }}>Used by</th><th scope="col" style={{ width: 80 }}><span className="sr">Remove</span></th>
                    </tr></thead>
                    <tbody>
                      {shown.map((r) => <RuntimeRow key={r.id} runtime={r} users={users(r)} onRemoved={reload} />)}
                    </tbody>
                  </table>
                </div>
              ) : shown && <p className="mid">None yet. The right one is downloaded when you first play a version.</p>}
              {listed && listed.length > 4 && (
                <button type="button" className="link" onClick={() => setAllRuntimes(!allRuntimes)}>{allRuntimes ? 'Show less' : 'Show more'}</button>
              )}
            </div>
          </section>
          <section><Memory id="set-ram" label="Memory for new instances" heading value={settings.ram} onChange={(ram) => saveSettings({ ram })} /></section>
          <section>
            <h2><label htmlFor="set-jvm">JVM arguments</label></h2>
            <input id="set-jvm" className="field mono fine" spellCheck={false} placeholder="Leave empty for Minecraft's own settings" value={jvm}
              onChange={(e) => setJvm(e.target.value)} onBlur={() => jvm !== settings.jvmArgs && saveSettings({ jvmArgs: jvm.trim() })} />
          </section>
          {/* A detail, unless it changes how games start. */}
          {(advanced || settings.gameArgs) && (
            <section>
              <h2><label htmlFor="set-game">Game arguments</label></h2>
              <input id="set-game" className="field mono fine" spellCheck={false} placeholder="Options for Minecraft itself, such as --fullscreen" value={game}
                onChange={(e) => setGame(e.target.value)} onBlur={() => game !== settings.gameArgs && saveSettings({ gameArgs: game.trim() })} />
            </section>
          )}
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
              <div className="actions">
                <button type="button" className="btn" onClick={() => void attempt(xl.openGameDir())}>{openFolder}</button>
                <button type="button" className="btn" onClick={() => void attempt(xl.chooseGameDir())}>Change</button>
              </div>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}

const modelName = (id: string) => STUDIO_MODELS.find(([model]) => model === id)?.[1] ?? id;

/** The key that lets Studio's AI work on the player's own Anthropic account, and which model it works with. The key is never shown again. */
function StudioAi() {
  const model = useStore((s) => s.settings.studioModel);
  const eula = useStore((s) => s.settings.studioEula);
  const advanced = useAdvanced();
  const [key, reload] = useLoad(() => xl.studioKey(), []);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<StudioKeyCheck>();
  // What Anthropic said is about the key and the model as they were then.
  useEffect(() => setChecked(undefined), [model, key?.hint]);
  // Whoever was sent here for a key finds the place for it in view, ready to paste into.
  const wanted = useStore((s) => s.route.page === 'settings' && s.route.show === 'ai');
  const field = useRef<HTMLInputElement>(null);
  const missing = key?.set === false;
  useEffect(() => {
    if (!wanted || !missing) return;
    field.current?.focus();
    field.current?.scrollIntoView({ block: 'center' });
  }, [wanted, missing]);

  const during = async (work: () => Promise<unknown>) => {
    setBusy(true);
    await work();
    setBusy(false);
  };
  const save = () => during(async () => {
    if (!(await attempt(xl.setStudioKey(typed.trim())))) return;
    // Nothing keeps what was typed, here or anywhere else in the window.
    setTyped('');
    reload();
  });
  const models = STUDIO_MODELS.some(([id]) => id === model) ? STUDIO_MODELS : [...STUDIO_MODELS, [model, model] satisfies [string, string]];

  return (
    <section>
      <h2>Studio's AI</h2>
      {key?.set ? (
        <div>
          <div className="person">
            <div className="grow">
              <p className="mono">sk-ant-{key.hint}</p>
              <p>Anthropic API key, kept {key.kept === 'keychain' ? "in this computer's keychain" : 'in a file only you can read'}</p>
            </div>
            <button type="button" className="btn" disabled={busy} onClick={() => void during(async () => setChecked(await attempt(xl.checkStudioKey())))}>Check</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void during(async () => {
              await attempt(xl.clearStudioKey());
              reload();
            })}>Remove</button>
          </div>
          {checked && (
            <p className={`fine ${checked.ok ? 'mid' : 'bad'}`} role="status" style={{ marginTop: 10 }}>
              {checked.ok ? `Anthropic takes the key, and it can use ${modelName(checked.model)}.` : checked.problem}
            </p>
          )}
        </div>
      ) : key && (
        <>
          <p className="mid">
            The AI that writes mods in Studio is Claude, on your own Anthropic account. It needs an API key from there, and each request costs what Anthropic charges for it.{' '}
            <button type="button" className="link" onClick={() => void attempt(xl.openExternal('https://platform.claude.com/settings/keys'))}>Get a key</button>
          </p>
          <form className="pair" onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}>
            <input
              ref={field} type="password" className="field mono fine" aria-label="Anthropic API key" placeholder="sk-ant-…" autoComplete="off" spellCheck={false}
              value={typed} onChange={(e) => setTyped(e.target.value)}
            />
            <button type="submit" className="btn" disabled={busy || !typed.trim()}>Save</button>
          </form>
        </>
      )}
      {/* A detail, unless another one than the usual was picked. */}
      {(advanced || model !== STUDIO_MODELS[0]![0]) && (
        <div className="pair">
          <label htmlFor="set-model">Model</label>
          <Select id="set-model" className="small" value={model} choices={models.map(([value, label]) => ({ value, label }))} onChange={(studioModel) => saveSettings({ studioModel })} />
        </div>
      )}
      {/* Mojang's server only runs for someone who agrees to its EULA, and that is nobody's to do but the player's. */}
      <div className="toggle">
        <span>
          Test mods in a world. This starts a Minecraft server without a window, and by turning it on you agree to{' '}
          <button type="button" className="link" onClick={() => void attempt(xl.openExternal('https://aka.ms/MinecraftEULA'))}>Minecraft's EULA</button>
        </span>
        <Switch label="Test mods in a world" on={eula} onChange={(studioEula) => saveSettings({ studioEula })} />
      </div>
    </section>
  );
}

function RuntimeRow({ runtime: r, users, onRemoved }: { runtime: Runtime; users: Instance[]; onRemoved: () => void }) {
  const platform = useStore((s) => s.platform);
  const advanced = useAdvanced();
  const [open, setOpen] = useState(false);
  const details = useId();
  const shown = advanced && open;
  return (
    <>
      {/* The button in the first cell is for the keyboard. Its clicks arrive here like any other in the row. */}
      <tr className={advanced ? 'opens' : undefined} onClick={advanced ? () => setOpen(!open) : undefined}>
        <th scope="row">
          {advanced ? (
            <button type="button" className="opener" aria-expanded={open} aria-controls={shown ? details : undefined}>
              <Chevron />
              Java {r.major}
            </button>
          ) : `Java ${r.major}`}
        </th>
        <td className="mono clip" title={r.build}>{r.build}</td>
        <td className="clip" title={r.path}>{r.managed ? 'XLauncher' : r.found ? 'Externally' : 'You, from a folder'}{r.arch !== 'arm64' && platform === 'darwin' ? ', Intel' : ''}</td>
        <td>{users.length === 1 ? '1 instance' : `${users.length} instances`}</td>
        <td className="end">
          {!r.found && (
            <button type="button" className="quiet tiny danger" aria-label={`Remove Java ${r.major}`} onClick={(e) => {
              e.stopPropagation();
              void attempt(xl.removeRuntime(r.id)).then(onRemoved);
            }}>Remove</button>
          )}
        </td>
      </tr>
      {shown && <tr id={details} className="details"><td colSpan={5}><RuntimeFacts runtime={r} users={users} /></td></tr>}
    </>
  );
}

function RuntimeFacts({ runtime: r, users }: { runtime: Runtime; users: Instance[] }) {
  const [more] = useLoad(() => xl.runtimeDetails(r.id), [r.id]);
  // Java takes a moment to answer. Until then every line it may fill is there, so little moves.
  const facts: [string, ReactNode][] = [
    ['Program', <PathLine name="Program" path={r.path} open={{ label: 'Show', run: () => xl.showRuntime(r.id) }} />],
    ['Java home', more ? <PathLine name="Java home" path={more.home} /> : '…'],
    ['Full version', more ? more.fullVersion ?? (more.runs ? '' : "Unknown. It doesn't start on this computer.") : '…'],
    ['Made by', more ? more.vendor : '…'],
    ['Virtual machine', more ? more.vm : '…'],
    ['Architecture', r.arch],
    ...(r.managed ? [["Mojang's name", more ? more.component : '…'], ['Size on disk', more ? bytes(more.size ?? 0) : '…']] satisfies [string, ReactNode][] : []),
    ['Used by', users.map((i) => i.name).join(', ') || 'No instances'],
  ];
  return (
    <dl className="facts">
      {facts.filter(([, value]) => value).map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd className="selectable">{value}</dd></Fragment>)}
    </dl>
  );
}
