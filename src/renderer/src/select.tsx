import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import type { Instance } from '@shared/types';
import { filterChoices, starredPart, type Choice } from './filter';
import { Segmented, StarFilledIcon, StarIcon } from './ui';

/** Lists longer than this can be searched. */
const SHORT = 8;
/** Space around the menu, how high it gets, how little is still enough to open downwards, and the title bar, which takes clicks for itself. */
const GAP = 6;
const TALLEST = 420;
const ENOUGH = 240;
const TITLEBAR = 52;

/** The picked choices, which is one at most in an ordinary list. */
const pickedOf = <T extends string>(value: T | T[] | undefined): T[] => (Array.isArray(value) ? value : value === undefined ? [] : [value]);

interface Props<T extends string> {
  /** Several when each group has a picked choice of its own. */
  value: T | T[] | undefined;
  choices: Choice<T>[];
  onChange: (value: T) => void;
  /** What a search looks through, like "versions". */
  find?: string;
  /** The group to open on. A picked choice from another group opens on its own, so it can be seen. */
  first?: string;
  /** The starred choices, which are at the top as well, whatever group is shown. Each choice gets a star with it. */
  starred?: string[];
  onStar?: (value: T, on: boolean) => void;
}

/** A button that opens a list to pick from, with a search when the list is long. Without a label element it needs a label. */
export function Select<T extends string>({ id, label, hint, icon, className = '', ...list }: Props<T> & {
  id?: string;
  label?: string;
  /** Shown instead of the picked choice. */
  hint?: string;
  /** Makes it a small button with only this on it. Pointing at it shows the label and the picked choice. */
  icon?: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const onClose = useCallback(() => setOpen(false), []);
  /** Closes the menu and gives the focus back. */
  const close = useCallback(() => {
    button.current?.focus();
    setOpen(false);
  }, []);
  const own = useId();
  const picked = pickedOf(list.value);
  const text = hint ?? list.choices.filter((c) => picked.includes(c.value)).map((c) => c.label).join(', ');
  return (
    <>
      <button
        ref={button} type="button" id={id} className={`${icon ? 'quiet tiny icon' : 'field select'} ${className}`} disabled={!list.choices.length}
        title={icon ? [label, text].filter(Boolean).join(': ') : undefined}
        role="combobox" aria-label={label} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? `${own}-list` : undefined}
        onClick={() => (open ? close() : setOpen(true))}
        // Pressing it while open must not take the focus first: that would close the menu, and the click would open it again.
        onMouseDown={(e) => open && e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          setOpen(true);
        }}
      >
        {icon ? <>{icon}<span className="sr">{text}</span></> : (
          <>
            <span className={`grow clip ${hint ? 'hint' : ''}`}>{text}</span>
            <svg width="10" height="6" viewBox="0 0 10 6" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m1 1 4 4 4-4" /></svg>
          </>
        )}
      </button>
      {open && <Menu {...list} id={own} label={label} fit={!!icon} button={button} close={close} onClose={onClose} />}
    </>
  );
}

function Menu<T extends string>({ value, choices, onChange, find, first, starred, onStar, id, label, fit, button, close, onClose }: Props<T> & {
  id: string;
  label?: string;
  /** Whether the menu is as wide as its choices, not as its button. */
  fit: boolean;
  button: RefObject<HTMLButtonElement | null>;
  close: () => void;
  onClose: () => void;
}) {
  const picked = pickedOf(value);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState(() => (first ? (choices.find((c) => picked.includes(c.value))?.group ?? first) : ''));
  // Until something else is pointed at, that is the best match, or without a search the picked choice.
  const [at, setAt] = useState<number>();
  const menu = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const opened = useRef(false);
  const pointed = useRef(false);
  const typed = useRef({ text: '', when: 0 });

  const long = choices.length > SHORT;
  const groups = useMemo(() => [...new Set(choices.flatMap((c) => c.group ?? []))], [choices]);
  // A search shows every choice once, the best match first.
  const top = useMemo(() => (starred && !query ? starredPart(choices, starred) : []), [choices, starred, query]);
  const found = useMemo(() => [...top, ...filterChoices(group ? choices.filter((c) => c.group === group) : choices, query)], [top, choices, group, query]);
  const active = Math.min(at ?? (query ? 0 : Math.max(0, found.findIndex((c) => picked.includes(c.value)))), found.length - 1);
  const sections = useMemo(() => {
    const all: { kind?: string; from: number; rows: Choice<T>[] }[] = [];
    found.forEach((choice, n) => {
      const last = all.at(-1);
      // A search puts the best match first, which can be from any part.
      // One group on its own needs its name only to end the starred ones.
      const kind = (!query && choice.part) || (group && !top.length ? undefined : choice.group);
      if (last && last.kind === kind) last.rows.push(choice);
      else all.push({ kind, from: n, rows: [choice] });
    });
    return all;
  }, [found, group, query, top]);

  const pick = (n: number) => {
    const choice = found[n];
    if (!choice) return;
    close();
    if (!picked.includes(choice.value)) onChange(choice.value);
  };
  const star = (n: number) => {
    const choice = found[n];
    if (!choice || !starred) return;
    const on = !starred.includes(choice.value);
    // A row more or less at the top moves the others. The one that was pressed stays the active one.
    pointed.current = true;
    setAt(query || n < top.length ? n : n + (on ? 1 : -1));
    onStar?.(choice.value, on);
  };
  const move = (n: number) => {
    pointed.current = false;
    setAt(n);
    // The arrows go back from the group buttons to the search.
    input.current?.focus();
  };
  const narrow = (next: { query?: string; group?: string }) => {
    pointed.current = false;
    setAt(undefined);
    if (next.query !== undefined) setQuery(next.query);
    if (next.group !== undefined) setGroup(next.group);
  };

  useLayoutEffect(() => {
    const el = menu.current!;
    const from = button.current!.getBoundingClientRect();
    el.showPopover();
    if (!fit) el.style.width = `${Math.max(from.width, long ? 280 : 0)}px`;
    const width = el.offsetWidth;
    const below = innerHeight - from.bottom - GAP * 2;
    const above = from.top - TITLEBAR - GAP * 2;
    el.style.left = `${Math.min(from.left, innerWidth - width - GAP)}px`;
    const up = above > below && Math.min(el.offsetHeight, ENOUGH) > below;
    if (up) {
      el.dataset.side = 'above';
      el.style.bottom = `${innerHeight - from.top + GAP}px`;
    } else el.style.top = `${from.bottom + GAP}px`;
    el.style.maxHeight = `${Math.min(TALLEST, up ? above : below)}px`;
    (input.current ?? list.current)?.focus();
    // Placed once, when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    // What the pointer is on is in view already. Scrolling would move it away.
    if (pointed.current) return;
    if (opened.current && at === undefined) list.current?.scrollTo(0, 0);
    const row = list.current?.querySelector('.at');
    // It opens at the top when the picked choice can be seen from there, so what is starred can be too.
    const far = !!row && row.getBoundingClientRect().bottom > list.current!.getBoundingClientRect().bottom;
    row?.scrollIntoView({ block: !opened.current && far ? 'center' : 'nearest' });
    opened.current = true;
  }, [active, at, found]);

  useEffect(() => {
    const { top } = button.current!.getBoundingClientRect();
    // The menu doesn't follow its button, so it closes when that moves.
    const scrolled = () => Math.abs((button.current?.getBoundingClientRect().top ?? top) - top) > 1 && onClose();
    window.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('resize', onClose);
    };
  }, [button, onClose]);

  /** Jumps to the choice that starts with what is typed, in a list without a search. */
  const jump = (key: string) => {
    const now = Date.now();
    const text = (now - typed.current.when < 700 ? typed.current.text : '') + key.toLowerCase();
    typed.current = { text, when: now };
    const n = found.findIndex((c) => c.label.toLowerCase().startsWith(text));
    if (n !== -1) move(n);
  };

  const keys = (e: KeyboardEvent<HTMLElement>) => {
    const { key } = e;
    const last = found.length - 1;
    if (e.nativeEvent.isComposing) return;
    if (key === 'Escape' || (key === 'Tab' && e.shiftKey && e.target === (input.current ?? list.current))) close();
    else if (key === 'Enter' || (key === ' ' && !long)) {
      // Enter on a group button presses that button.
      if (e.target instanceof HTMLButtonElement) return;
      pick(active);
    } else if (key === 'ArrowDown') move(active >= last ? 0 : active + 1);
    else if (key === 'ArrowUp') move(active <= 0 ? last : active - 1);
    else if (key === 'PageDown') move(Math.min(active + 8, last));
    else if (key === 'PageUp') move(Math.max(active - 8, 0));
    else if (key === 'Home' && !long) move(0);
    else if (key === 'End' && !long) move(last);
    else if (key.length === 1 && !long && !e.metaKey && !e.ctrlKey && !e.altKey) jump(key);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const rowOf = (target: EventTarget) => {
    const row = (target as Element).closest<HTMLElement>('[role="option"]');
    return row ? Number(row.dataset.n) : undefined;
  };
  const current = found.length ? `${id}-${active}` : undefined;

  return (
    <div
      ref={menu} className="menu" popover="manual" onKeyDown={keys}
      // Another window coming to the front doesn't close it, anything else that takes the focus does.
      onBlur={(e) => document.hasFocus() && !e.currentTarget.contains(e.relatedTarget) && onClose()}
      // Pressing anything in here leaves the focus in the search.
      onMouseDown={(e) => e.target !== input.current && e.preventDefault()}
    >
      {long && (
        <header>
          <input
            ref={input} role="combobox" aria-label={`Search ${find ?? ''}`.trim()} placeholder={`Search ${find ?? ''}`.trim()} autoComplete="off" spellCheck={false}
            aria-expanded="true" aria-controls={`${id}-list`} aria-activedescendant={current} aria-autocomplete="list"
            value={query} onChange={(e) => narrow({ query: e.target.value })}
          />
          {groups.length > 1 && (
            <Segmented label="Show" className="small" value={group} onChange={(g) => narrow({ group: g })}
              options={[{ value: '', label: 'All' }, ...groups.map((g) => ({ value: g, label: g }))]} />
          )}
        </header>
      )}
      <div
        ref={list} id={`${id}-list`} role="listbox" aria-label={label ?? button.current?.labels[0]?.textContent} aria-multiselectable={Array.isArray(value) || undefined}
        tabIndex={-1} aria-activedescendant={long ? undefined : current} hidden={!found.length}
        onPointerMove={(e) => {
          const n = rowOf(e.target);
          if (n === undefined || n === active) return;
          pointed.current = true;
          setAt(n);
        }}
        onClick={(e) => {
          const n = rowOf(e.target);
          if (n === undefined) return;
          if ((e.target as Element).closest('.star')) star(n);
          else pick(n);
        }}
      >
        {sections.map(({ kind, from, rows }) => {
          const options = rows.map((choice, i) => (
            <Row key={choice.value} id={`${id}-${from + i}`} n={from + i} choice={choice} active={from + i === active} picked={picked.includes(choice.value)} starred={starred?.includes(choice.value)} />
          ));
          return kind
            ? <div key={kind} role="group" aria-label={kind}><div className="kind" role="presentation">{kind}</div>{options}</div>
            : options;
        })}
      </div>
      {!found.length && <p role="status">{group ? `Nothing in ${group} matches that.` : 'Nothing matches that.'}</p>}
    </div>
  );
}

/** Only the rows that change are drawn again, as there can be close to a thousand. */
const Row = memo(({ id, n, choice, active, picked, starred }: {
  id: string;
  n: number;
  choice: Choice;
  active: boolean;
  picked: boolean;
  /** Without it, the choice can't be starred. */
  starred?: boolean;
}) => (
  <div id={id} role="option" aria-selected={picked} data-n={n} className={active ? 'at' : undefined}>
    <span className="grow clip">{choice.label}</span>
    {choice.note && <small>{choice.note}</small>}
    {starred !== undefined && (
      <button type="button" className="star" tabIndex={-1} aria-label={`Star ${choice.label}`} aria-pressed={starred} title={starred ? 'Remove from Starred' : 'Add to Starred'}>
        {starred ? <StarFilledIcon /> : <StarIcon />}
      </button>
    )}
    <svg width="12" height="10" viewBox="0 0 12 10" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true"><path d="m1 5 3.5 3.5L11 1" /></svg>
  </div>
));

const SIZES: Choice<Instance['window']>[] = [
  { value: 'default', label: 'Minecraft decides' },
  { value: 'fullscreen', label: 'Fullscreen' },
  { value: '1920x1080', label: '1920 × 1080' },
  { value: '1600x900', label: '1600 × 900' },
  { value: '1280x720', label: '1280 × 720' },
];
const INHERITED = SIZES.map((s) => (s.value === 'default' ? { ...s, label: 'Same as in Settings' } : s));

export const WindowSizeSelect = ({ id, value, onChange, inherit }: { id: string; value: Instance['window']; onChange: (v: Instance['window']) => void; inherit?: boolean }) => (
  <Select id={id} value={value} choices={inherit ? INHERITED : SIZES} onChange={onChange} />
);
