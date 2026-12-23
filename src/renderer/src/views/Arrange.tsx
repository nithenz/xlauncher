import { Fragment, useEffect, useMemo, useState, type ReactNode, type RefObject } from 'react';
import { groupItems, sortItems, type ItemGroup, type Listed } from '@shared/sort';
import type { Settings } from '@shared/types';
import type { Choice } from '../filter';
import { Select } from '../select';
import { saveSettings, useStore } from '../store';
import { SortIcon } from '../ui';

type Arrangement = `sort:${Settings['sort']}` | `group:${Settings['group']}`;
const choices = (last: string, date: string): Choice<Arrangement>[] => [
  { value: 'sort:played', label: `${last} (default)`, group: 'Sort by' },
  { value: 'sort:created', label: 'Last created', group: 'Sort by' },
  { value: 'sort:opened', label: 'Last opened', group: 'Sort by' },
  { value: 'sort:version', label: 'Game version', group: 'Sort by' },
  { value: 'group:played', label: `${date} (default)`, group: 'Group by' },
  { value: 'group:loader', label: 'Modloader', group: 'Group by' },
  { value: 'group:version', label: 'Game version', group: 'Group by' },
  { value: 'group:none', label: 'No group', group: 'Group by' },
];

/** The lists that can be sorted and grouped, each with the settings that remember how. */
const LISTS = {
  instances: { title: 'Instances', sort: 'sort', group: 'group', never: 'Not played', choices: choices('Last played', 'Played date') },
  servers: { title: 'Servers', sort: 'serverSort', group: 'serverGroup', never: 'Not started', choices: choices('Last started', 'Started date') },
} as const;
type List = keyof typeof LISTS;

const midnight = () => new Date().setHours(0, 0, 0, 0);

/** When today began. The launcher can stay open for days, so this changes at midnight. */
function useToday(): number {
  const [today, setToday] = useState(midnight);
  useEffect(() => {
    const timer = setInterval(() => setToday(midnight()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return today;
}

/** The items of a list in the picked order and groups, and all of them in the order they are shown. */
export function useArranged<T extends Listed>(list: List, all: T[]): { groups: ItemGroup<T>[]; items: T[]; sort: Settings['sort']; group: Settings['group'] } {
  const { never, ...keys } = LISTS[list];
  const sort = useStore((s) => s.settings[keys.sort]);
  const group = useStore((s) => s.settings[keys.group]);
  const today = useToday();
  return useMemo(() => {
    const groups = groupItems(sortItems(all, sort), group, today, never);
    return { groups, items: groups.flatMap((g) => g.items), sort, group };
  }, [all, sort, group, today, never]);
}

/** The buttons of a list's items, in the order they are shown. */
export const itemsIn = (list: RefObject<HTMLElement | null>) => [...(list.current?.querySelectorAll<HTMLElement>('[aria-pressed]') ?? [])];

/** Finds the item above or below another one. A row that doesn't reach that far gives its last one. */
function inNextRow(items: HTMLElement[], from: number, step: number): number {
  const start = items[from];
  let at = from;
  while (items[at] && items[at]!.offsetTop === start!.offsetTop) at += step;
  const row = items[at]?.offsetTop;
  return row === undefined ? at : items.findLastIndex((item) => item.offsetTop === row && item.offsetLeft <= start!.offsetLeft);
}

/**
 * The arrow keys pick another item, unless something outside the list has the focus. Up and down go to the next row, also
 * when that is in another group. Left and right are for a grid only. With none selected, they start at the first item, or
 * at the last one when going back.
 */
export function useArrows(list: RefObject<HTMLElement | null>, items: { id: string }[], selected: string | undefined, pick: (id: string) => void, grid = false) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const s = useStore.getState();
      const rows = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      const step = rows ?? (grid ? { ArrowRight: 1, ArrowLeft: -1 }[e.key] : undefined);
      const focused = document.activeElement ?? document.body;
      const inList = !!list.current?.contains(focused);
      if (!step || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || s.palette || s.dialog || !(inList || focused === document.body)) return;
      e.preventDefault();
      const buttons = itemsIn(list);
      const from = items.findIndex((i) => i.id === selected);
      const at = from < 0 ? (step > 0 ? 0 : buttons.length - 1) : rows ? inNextRow(buttons, from, rows) : from + step;
      const button = buttons[at];
      if (!items[at] || !button) return;
      pick(items[at].id);
      button.scrollIntoView({ block: 'nearest' });
      if (inList) button.focus();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
}

/** Brings the selected item into view, at the start and when something changes that can move it. */
export function useInView(list: RefObject<HTMLElement | null>, changes: unknown[]) {
  useEffect(() => {
    list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, changes);
}

/** The heading of a list, with the button that sorts and groups it. */
export function ListHeading({ list }: { list: List }) {
  const { title, choices, ...keys } = LISTS[list];
  const count = useStore((s) => s[list].length);
  const sort = useStore((s) => s.settings[keys.sort]);
  const group = useStore((s) => s.settings[keys.group]);
  return (
    <>
      <h2>{title} <span className="count mono dim">{count}</span></h2>
      <Select<Arrangement>
        label="Sort and group" icon={<SortIcon />} value={[`sort:${sort}`, `group:${group}`]} choices={choices}
        onChange={(v) => {
          const [setting, by] = v.split(':') as ['sort' | 'group', string];
          saveSettings({ [keys[setting]]: by });
        }}
      />
    </>
  );
}

/** The groups under their titles. Without groups, there is only what is in them. */
export const Groups = <T,>({ groups, children }: { groups: ItemGroup<T>[]; children: (items: T[], last: boolean) => ReactNode }) =>
  groups.map(({ title, items }, n) => {
    const content = children(items, n === groups.length - 1);
    return title
      ? <div key={title} role="group" aria-label={title} className="group"><h3>{title}</h3>{content}</div>
      : <Fragment key="">{content}</Fragment>;
  });
