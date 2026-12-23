import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { LogLine } from '@shared/types';
import { xl } from '../api';
import { attempt, onLog, toast } from '../store';
import { Segmented } from '../ui';
import { LogFind } from './LogFind';

type Level = 'All' | 'Warnings' | 'Errors';
/** The lines under an exception that say where it came from. */
const TRACE = /^\s*(at |\.\.\. \d+ more)/;

/** The log of an instance or a server, with a filter and a search. It keeps up with new lines. */
export function LogView({ id, load, round, label, status, tone, empty, openLogs, above, below }: {
  /** Whose lines to listen for. */
  id: string;
  load: () => Promise<LogLine[]>;
  /** Loads the log again when it changes. */
  round?: number;
  label: string;
  /** One line about how it is going. Gets whether there is anything in the log. */
  status: (lines: boolean) => string;
  tone: 'good' | 'bad' | 'mid';
  /** Shown instead of an empty log. */
  empty: string;
  openLogs: () => Promise<void>;
  above?: ReactNode;
  below?: ReactNode;
}) {
  const [lines, setLines] = useState<LogLine[]>();
  const [level, setLevel] = useState<Level>('All');
  const box = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  /** Keeps up with new lines only while the end of the log is in view. */
  const follow = () => {
    const el = box.current;
    if (el) pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  useEffect(() => {
    let live = true;
    const read = () => void attempt(load()).then((l) => live && l && setLines(l));
    read();
    // New lines come in batches. The first batch can overlap with what was just loaded, so reload then.
    let first = true;
    const off = onLog((from, more) => {
      if (from !== id) return;
      if (first) {
        first = false;
        read();
      } else setLines((old) => [...(old ?? []), ...more].slice(-5000));
    });
    return () => {
      live = false;
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, round]);

  const shown = useMemo(
    () => (lines ?? []).filter((l) => level === 'All' || l.level === 'ERROR' || (level === 'Warnings' && l.level === 'WARN')),
    [lines, level],
  );
  // A message and the stack trace under it count once.
  const count = useMemo(() => {
    const starts = (lines ?? []).filter((l, i, all) => l.time || l.text.startsWith('[') || (!TRACE.test(l.text) && all[i - 1]?.level !== l.level));
    return { WARN: starts.filter((l) => l.level === 'WARN').length, ERROR: starts.filter((l) => l.level === 'ERROR').length };
  }, [lines]);
  useEffect(() => {
    if (pinned.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [shown]);
  // The end of the log also stays in view when the log gets shorter, as it does below an open command.
  useEffect(() => {
    const el = box.current!;
    const resized = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
    });
    resized.observe(el);
    return () => resized.disconnect();
  }, []);

  const text = status(!!lines?.length);
  return (
    <main className="column">
      <div className="tools">
        <Segmented label="Log level" value={level} onChange={setLevel} options={[
          { value: 'All', label: 'All' }, { value: 'Warnings', label: 'Warnings', count: count.WARN, tone: 'warn' }, { value: 'Errors', label: 'Errors', count: count.ERROR, tone: 'bad' },
        ]} />
        <LogFind log={box} lines={shown} filter={level} onJump={() => void (pinned.current = false)} onClose={follow}>
          <p className={`grow clip ${tone}`} style={{ paddingLeft: 8 }} title={text}>{text}</p>
        </LogFind>
        <button type="button" className="btn" onClick={() => void attempt(openLogs())}>Open logs</button>
        <button type="button" className="btn" disabled={!shown.length} onClick={() => void attempt(xl.copyText(shown.map((l) => `${l.time} ${l.level} ${l.text}`.trim()).join('\n'))).then(() => toast('Log copied.'))}>Copy log</button>
      </div>
      {above}
      <div className="log selectable" ref={box} tabIndex={0} role="log" aria-label={label} onScroll={follow}>
        {shown.map((l, i) => (
          <div key={i} className={TRACE.test(l.text) ? `${l.level} trace` : l.level}><span>{l.time}</span><span>{l.time && l.level}</span><span>{l.text}</span></div>
        ))}
        {lines && !shown.length && (
          <div><span /><span /><span>{level === 'All' ? empty : `No ${level.toLowerCase()} in this session.`}</span></div>
        )}
      </div>
      {below}
    </main>
  );
}
