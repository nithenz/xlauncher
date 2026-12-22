import { xl } from '../api';
import { attempt, go, saveSettings, useStore } from '../store';
import { Glyph, SignIn } from '../ui';

export function Welcome() {
  const { signInReady, gameDirLabel, version } = useStore();
  const finish = () => {
    saveSettings({ onboarded: true });
    go({ page: 'library' });
  };
  return (
    <div className="welcome">
      <div className="drag" />
      <section className="welcome-left">
        <Glyph size={96} />
        <h1>XLauncher</h1>
        <p>Every version, loader and modpack in one window. The same app on macOS, Windows and Linux.</p>
        <span className="mono dim" style={{ fontSize: 13 }}>Version {version}</span>
      </section>
      <section className="welcome-right scroll">
        {signInReady && (
          <>
            <h2>Sign in with your Microsoft account</h2>
            <p>Sign-in happens in your browser, on Microsoft's own page. XLauncher only receives a token and never sees your password.</p>
          </>
        )}
        <SignIn onDone={finish} />
        <div className="ruled">
          <div className="grow stack">
            <span className="mid" style={{ fontSize: 13 }}>Game folder</span>
            <span className="mono clip" style={{ fontSize: 13 }} title={gameDirLabel}>{gameDirLabel}</span>
          </div>
          <button type="button" className="btn" onClick={() => void attempt(xl.chooseGameDir())}>Change</button>
        </div>
        <div className="pair">
          <button type="button" className={signInReady ? 'btn' : 'btn pri'} onClick={finish}>{signInReady ? 'Set up later' : 'Continue without an account'}</button>
          <span className="dim" style={{ fontSize: 13 }}>Not affiliated with Mojang or Microsoft.</span>
        </div>
      </section>
    </div>
  );
}
