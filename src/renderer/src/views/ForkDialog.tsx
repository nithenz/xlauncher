import { useRef, useState } from 'react';
import { copyName, type Instance } from '@shared/types';
import { fork } from '../store';
import { Modal } from '../ui';

/** Says what forking an instance makes, and asks whether its worlds come along. */
export function ForkDialog({ instance }: { instance: Instance }) {
  const [worlds, setWorlds] = useState(false);
  const go = useRef<HTMLButtonElement>(null);
  return (
    <Modal title="fork-title" className="fork" first={go}>
      {(close) => (<>
        <h1 id="fork-title">Fork {instance.name}?</h1>
        <div>
          <p>A new copy of this instance will be created under the name <strong>{copyName(instance.name)}</strong>.</p>
          <p aria-live="polite">{worlds ? 'Its worlds will be copied too.' : <span className="warn">Its worlds won't be copied.</span>}</p>
        </div>
        <button type="button" role="checkbox" aria-checked={worlds} className="check" onClick={() => setWorlds(!worlds)}><span />Copy worlds too</button>
        <div className="actions">
          <button type="button" className="btn" onClick={close}>Cancel</button>
          <button ref={go} type="button" className="btn pri" onClick={() => {
            close();
            void fork(instance.id, worlds);
          }}>Continue</button>
        </div>
      </>)}
    </Modal>
  );
}
