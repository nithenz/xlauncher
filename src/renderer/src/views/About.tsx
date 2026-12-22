import { Fragment, useEffect, useRef, useState } from 'react';
import { xl } from '../api';
import { attempt, openAbout, useStore } from '../store';
import { Chunk } from '../ui';

export function About() {
  const facts = useStore((s) => s.about);
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLDialogElement>(null);
  // A modal dialog keeps the focus inside, closes on Escape and gives the focus back.
  useEffect(() => box.current?.showModal(), []);
  const close = () => box.current?.close();
  return (
    <dialog ref={box} className="about" aria-labelledby="about-title" onClose={() => openAbout(false)} onClick={(e) => e.target === e.currentTarget && close()}>
      <div>
        <Chunk scene="meadow" />
        <h1 id="about-title">XLauncher</h1>
        <dl className="facts">
          {facts.map(([label, value]) => (
            <Fragment key={label}><dt>{label}</dt><dd className="mono selectable">{value}</dd></Fragment>
          ))}
        </dl>
        <p>Not affiliated with Mojang or Microsoft.</p>
        <div className="actions">
          <button type="button" className="btn" onClick={() => void attempt(async () => {
            await xl.copyText(facts.map((f) => f.join(': ')).join('\n'));
            setCopied(true);
          })}>{copied ? 'Copied' : 'Copy details'}</button>
          <button type="button" className="btn pri" onClick={close}>Close</button>
        </div>
      </div>
    </dialog>
  );
}
