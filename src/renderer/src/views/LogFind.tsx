import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { LogLine } from '@shared/types';
import { occurrences } from '../format';
import { useStore } from '../store';
import { useMac } from '../ui';

/** One place where the text was found. `start` counts from the beginning of the row. */
interface Match { line: LogLine; row: number; start: number; range: StaticRange }

/** Finds text in every column of the log, as it is on screen. Row n of the log shows line n. */
function search(log: HTMLElement, lines: LogLine[], text: string): Match[] {
  if (!text) return [];
  return lines.flatMap((line, row) => {
    let before = 0;
    return [...(log.children[row]?.children ?? [])].flatMap((cell) => {
      const node = cell.firstChild;
      const content = node?.textContent ?? '';
      const offset = before;
      before += content.length;
      return occurrences(content, text).map(([from, to]) => ({
        line, row, start: offset + from,
        range: new StaticRange({ startContainer: node!, startOffset: from, endContainer: node!, endOffset: to }),
      }));
    });
  });
}

/** Where a match is in the window. Slow for rows out of view, so only for one at a time. */
function place({ range }: Match): DOMRect {
  const live = document.createRange();
  live.setStart(range.startContainer, range.startOffset);
  live.setEnd(range.endContainer, range.endOffset);
  return live.getBoundingClientRect();
}

/** Marks text without changing the log's elements. */
function paint(name: string, matches: Match[], priority = 0) {
  const highlight = new Highlight();
  highlight.priority = priority;
  for (const m of matches) highlight.add(m.range);
  CSS.highlights.set(name, highlight);
  return () => void CSS.highlights.delete(name);
}

/** ⌘F or Ctrl F for the log. Takes the place of its children while it is open. */
export function LogFind({ log, lines, filter, onJump, onClose, children }: {
  log: RefObject<HTMLElement | null>;
  lines: LogLine[];
  /** What decides which lines are shown. The match is brought back into view when it changes. */
  filter: string;
  onJump: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const mac = useMac();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [{ matches, at }, setFound] = useState<{ matches: Match[]; at: number }>({ matches: [], at: -1 });
  const input = useRef<HTMLInputElement>(null);
  const asked = useRef('');
  const text = open ? query : '';

  const show = (match?: Match) => {
    const box = log.current;
    if (!match || !box) return;
    onJump();
    const view = box.getBoundingClientRect();
    const spot = place(match);
    if (spot.top < view.top || spot.bottom > view.bottom) box.scrollTop += (spot.top + spot.bottom - view.top - view.bottom) / 2;
  };
  const step = (by: number) => {
    if (!matches.length) return;
    const next = (at + by + matches.length) % matches.length;
    setFound({ matches, at: next });
    show(matches[next]);
  };
  const close = () => {
    setOpen(false);
    log.current?.focus({ preventScroll: true });
    onClose();
  };

  useLayoutEffect(() => {
    const box = log.current;
    if (!box) return;
    const found = search(box, lines, text);
    const old = matches[at];
    const row = old ? lines.indexOf(old.line) : -1;
    let next: number;
    if (old && row >= 0) {
      // Stay where it was, or go on from there when the text changed.
      next = found.findIndex((m) => m.row > row || (m.row === row && m.start >= old.start));
    } else if (old) {
      next = Math.min(at, found.length - 1);
    } else {
      // Measuring rows is quick. Measuring each match would lay out the whole log.
      const { top } = box.getBoundingClientRect();
      const inView = found.length ? [...box.children].findIndex((r) => r.getBoundingClientRect().bottom > top) : 0;
      next = found.findIndex((m) => m.row >= inView);
    }
    // With nothing further down, the closest one is the last.
    if (next < 0) next = found.length - 1;
    setFound({ matches: found, at: next });
    // New lines must not pull the log back to the match.
    const ask = `${filter} ${text}`;
    if (ask !== asked.current) show(found[next]);
    asked.current = ask;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, text, filter]);

  useLayoutEffect(() => paint('found', matches), [matches]);
  useLayoutEffect(() => paint('found-here', matches.slice(at, at + 1), 1), [matches, at]);
  useEffect(() => {
    if (open) input.current?.select();
  }, [open]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const s = useStore.getState();
      if (e.isComposing || s.palette || s.aboutOpen) return;
      const hotkey = (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey;
      // Other alphabets have their own letter on the key.
      const letter = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : e.code.replace('Key', '').toLowerCase();
      if (hotkey && letter === 'f' && !e.shiftKey) {
        setOpen(true);
        input.current?.focus();
        input.current?.select();
      } else if (open && hotkey && letter === 'g') step(e.shiftKey ? -1 : 1);
      else if (open && e.key === 'Escape') close();
      else return;
      e.preventDefault();
    };
    // Gets the key before the page does, where Escape goes back to the library.
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });

  if (!open) return children;
  return (
    <div className="log-find" role="search">
      <label htmlFor="log-q" className="sr">Find in the log</label>
      <input
        id="log-q" ref={input} className="line-input" autoFocus autoComplete="off" placeholder="Find in the log" value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          step(e.shiftKey ? -1 : 1);
        }}
      />
      <span className="mono" role="status">{text && (matches.length ? `${at + 1} of ${matches.length}` : 'No matches')}</span>
      <button type="button" className="quiet tiny" aria-label="Previous match" disabled={!matches.length} onClick={() => step(-1)}>↑</button>
      <button type="button" className="quiet tiny" aria-label="Next match" disabled={!matches.length} onClick={() => step(1)}>↓</button>
      <button type="button" className="quiet tiny" aria-label="Close find" onClick={close}>✕</button>
    </div>
  );
}
