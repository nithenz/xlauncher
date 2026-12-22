import { useState } from 'react';
import type { Instance } from '@shared/types';
import { LOADER_NAMES } from '@shared/types';
import { xl } from '../api';
import { bytes } from '../format';
import { attempt } from '../store';
import { useLoad, useShowFile } from '../ui';

/** Every library the game starts with. The first launch can add to them and downloads the missing ones. */
export function Libraries({ instance }: { instance: Instance }) {
  const { id } = instance;
  const [list] = useLoad(() => xl.libraries(id), [id, instance.loaderVersion, instance.lastPlayed]);
  const [query, setQuery] = useState('');
  const showFile = useShowFile();
  if (!list) return <main className="grow" />;

  const words = query.toLowerCase().split(/\s+/);
  const shown = list.libraries.filter((l) => words.every((w) => `${l.id} ${l.from}`.toLowerCase().includes(w)));
  const size = shown.reduce((n, l) => n + (l.size ?? 0), 0);
  return (
    <main className="column">
      <div className="tools">
        <label htmlFor="lib-q" className="sr">Filter libraries</label>
        <input id="lib-q" className="line-input" placeholder="Filter libraries" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" spellCheck={false} />
        <p className="mid" role="status">{shown.length} {shown.length === 1 ? 'library' : 'libraries'}{size > 0 && `, ${bytes(size)}`}</p>
      </div>
      <div className="grow scroll pad">
        {!list.complete && <p className="note">{LOADER_NAMES[instance.loader]} is installed at the first launch. Its own libraries show up here after that.</p>}
        {shown.length > 0 ? (
          <table className="table">
            <thead>
              <tr>
                <th scope="col" style={{ width: '32%' }}>Library</th>
                <th scope="col">Group</th>
                <th scope="col" style={{ width: '18%' }}>Version</th>
                <th scope="col" style={{ width: 96 }}>From</th>
                <th scope="col" style={{ width: 84 }}>Size</th>
                <th scope="col" style={{ width: 104 }}><span className="sr">Show</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((l) => (
                <tr key={l.id} className={l.exists ? '' : 'off'}>
                  <th scope="row" className="clip selectable" title={l.path}>{l.name}{l.classifier && <span className="dim"> {l.classifier}</span>}</th>
                  <td className="clip selectable" title={l.group}>{l.group}</td>
                  <td className="mono clip selectable" title={l.version}>{l.version}</td>
                  <td>{l.from}</td>
                  <td className="mono">{l.size === undefined ? '—' : bytes(l.size)}</td>
                  <td className="end">
                    {l.exists
                      ? <button type="button" className="quiet tiny" title={showFile} aria-label={`${showFile}: ${l.name}`} onClick={() => void attempt(xl.showLibrary(id, l.id))}>Show</button>
                      : <span className="dim" style={{ paddingRight: 8 }}>Not there yet</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="note">No library matches that.</p>}
      </div>
    </main>
  );
}
