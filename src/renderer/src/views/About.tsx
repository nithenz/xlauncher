import { Fragment, useState } from 'react';
import { xl } from '../api';
import { attempt, useStore } from '../store';
import { Chunk, Modal } from '../ui';

export function About() {
  const facts = useStore((s) => s.about);
  const [copied, setCopied] = useState(false);
  return (
    <Modal title="about-title" className="about">
      {(close) => (<>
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
      </>)}
    </Modal>
  );
}
