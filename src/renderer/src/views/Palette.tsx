import { useEffect, useRef, useState, type ReactNode } from 'react';
import { versionLine } from '../format';
import { go, newPage, nextInstance, openDialog, openPalette, phaseOf, play, saveSettings, selectedInstance, showGrid, showInstance, showWorld, stop, useStore } from '../store';
import { Chunk, Key } from '../ui';

interface Entry { id: string; run: () => void; content: ReactNode }

export function Palette() {
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const instances = useStore((s) => s.instances);
  const current = useStore(nextInstance);
  const selected = useStore(selectedInstance);
  const running = useStore((s) => (current ? phaseOf(s.sessions[current.id]) !== 'idle' : false));
  const fresh = useStore((s) => newPage(s.route));
  const back = useRef(document.activeElement as HTMLElement | null);
  const close = () => openPalette(false);
  useEffect(() => () => back.current?.focus?.(), []);

  const q = query.trim().toLowerCase();
  const dark = document.documentElement.dataset.theme !== 'light';
  const all: { label: string; key?: ReactNode; run: () => void }[] = [
    ...(current ? [running
      ? { label: `Stop ${current.name}`, key: <Key of="." />, run: () => stop(current.id) }
      : { label: `Play ${current.name}`, run: () => play(current.id) }] : []),
    { label: 'Show every instance as a grid', key: <Key of="G" />, run: showGrid },
    ...(selected ? [{ label: 'Go to the selected world', key: <Key of="1" />, run: () => showWorld(selected.id) }] : []),
    { label: 'New instance', key: fresh === 'new' && <Key of="N" />, run: () => go({ page: 'new' }) },
    { label: 'Discover modpacks and mods', key: <Key of="2" />, run: () => go({ page: 'discover' }) },
    { label: 'Servers', key: <Key of="3" />, run: () => go({ page: 'servers' }) },
    { label: 'New server', key: fresh === 'new-server' && <Key of="N" />, run: () => go({ page: 'new-server' }) },
    { label: 'Open settings', key: <Key of="," />, run: () => go({ page: 'settings' }) },
    { label: `Switch to the ${dark ? 'light' : 'dark'} theme`, run: () => saveSettings({ theme: dark ? 'light' : 'dark' }) },
    { label: 'About XLauncher', run: () => openDialog('about') },
  ];
  // Without a search only the commands from the top matter, so instances stay in view.
  const commands = all.filter((c) => (q ? c.label.toLowerCase().includes(q) : true)).slice(0, q ? 7 : 4);
  const found = instances.filter((i) => `${i.name} ${versionLine(i)}`.toLowerCase().includes(q)).slice(0, 5);
  const entries: Entry[] = [
    ...commands.map((c) => ({ id: `c-${c.label}`, run: c.run, content: <><span className="grow">{c.label}</span>{c.key}</> })),
    ...found.map((i) => ({ id: `i-${i.id}`, run: () => showInstance(i.id), content: <><Chunk scene={i.scene} /><span className="grow clip">{i.name}</span><small>{versionLine(i)}</small></> })),
  ];
  const active = Math.min(at, entries.length - 1);
  const run = (entry?: Entry) => {
    if (!entry) return;
    close();
    entry.run();
  };
  const option = (entry: Entry, n: number) => (
    <div key={entry.id} id={entry.id} role="option" aria-selected={n === active} onPointerMove={() => setAt(n)} onClick={() => run(entry)}>{entry.content}</div>
  );

  return (
    <div className="veil" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search and commands">
        <header>
          <label htmlFor="xl-q" className="sr">Search or run a command</label>
          <input
            id="xl-q" autoFocus autoComplete="off" placeholder="Search or run a command" value={query} role="combobox"
            aria-expanded="true" aria-controls="xl-found" aria-activedescendant={entries[active]?.id}
            onChange={(e) => {
              setQuery(e.target.value);
              setAt(0);
            }}
            onKeyDown={(e) => {
              const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
              if (step && entries.length) setAt((active + step + entries.length) % entries.length);
              else if (e.key === 'Enter') run(entries[active]);
              else if (e.key === 'Escape' || e.key === 'Tab') close();
              else return;
              e.preventDefault();
              e.stopPropagation();
            }}
          />
          <button type="button" className="quiet tiny" onClick={close} tabIndex={-1}><Key of="Esc" alone /></button>
        </header>
        <div id="xl-found" role="listbox" aria-label="Results">
          {commands.map((_, n) => option(entries[n]!, n))}
          {!entries.length && <p className="mid" style={{ padding: 12 }}>Nothing matches that. Try a name, a version or a loader.</p>}
        </div>
        {found.length > 0 && <div role="listbox" aria-label="Instances">{found.map((_, n) => option(entries[commands.length + n]!, commands.length + n))}</div>}
      </div>
    </div>
  );
}
