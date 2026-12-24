import { timeOfDay } from '@shared/dates';
import type { DateStyle, Instance, Runtime } from '@shared/types';
import { LOADER_NAMES } from '@shared/types';

const DAY = 86_400_000;
const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

let dates: DateStyle = { locale: 'en-US', hour12: true };
/** Sets how dates are written from now on. It comes from the system, before anything is shown. */
export const setDates = (style: DateStyle) => void (dates = style);
const part = (ms: number, options: Intl.DateTimeFormatOptions) => new Date(ms).toLocaleDateString(dates.locale, options);

/** "Today", "Yesterday", "Friday", "December 9", "December 9, 2025". Or "9 December", where the day comes first. */
export function day(ms: number): string {
  const days = Math.round((midnight(Date.now()) - midnight(ms)) / DAY);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return part(ms, { weekday: 'long' });
  const sameYear = new Date(ms).getFullYear() === new Date().getFullYear();
  return part(ms, { day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** The same, for the middle of a sentence. */
export const dayInline = (ms: number) => day(ms).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase());

export function dayTime(ms: number): string {
  return day(ms) === 'Today' ? `Today, ${timeOfDay(ms, dates)}` : day(ms);
}

const two = (n: number) => String(n).padStart(2, '0');
export const clock = (seconds: number) =>
  `${two(Math.floor(seconds / 3600))}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;

export function played(seconds: number): string {
  if (seconds < 60) return '';
  const hours = seconds / 3600;
  return hours < 1 ? `${Math.floor(seconds / 60)} min` : `${hours < 10 ? hours.toFixed(1).replace('.0', '') : Math.round(hours)} h`;
}

export function bytes(n: number): string {
  if (n < 1024 ** 2) return `${Math.ceil(n / 1024)} KB`;
  return n < 1024 ** 3 ? `${Math.round(n / 1024 ** 2)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`;
}

const display = (max: number, part: number) => `calc(${Math.round(max * part)}px * var(--title))`;

/** Big display type that steps down for long names, and once more in the compact interface. */
export const titleSize = (name: string, max: number) =>
  display(max, name.length <= 14 ? 1 : name.length <= 22 ? 0.8 : name.length <= 34 ? 0.62 : 0.48);

/** The same for a single word, like the name of a player. It has nowhere to wrap, so it steps down sooner and stays on one line. */
export const wordSize = (word: string, max: number) =>
  display(max, word.length <= 8 ? 1 : word.length <= 11 ? 0.8 : word.length <= 14 ? 0.62 : 0.48);

/** Where some text is in a line, in any case. Gives the start and end of each place. */
export const occurrences = (line: string, text: string): [number, number][] =>
  [...line.matchAll(new RegExp(text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'), 'giu'))].map((m) => [m.index, m.index + m[0].length]);

export const versionLine = (i: Pick<Instance, 'mc' | 'loader'>) => `${i.mc} ${LOADER_NAMES[i.loader]}`;

export function javaLabel(i: Instance, runtimes: Runtime[] = []): string {
  const major = i.java === 'auto' ? i.javaMajor : (runtimes.find((r) => r.id === i.java)?.major ?? i.javaMajor);
  return major ? `Java ${major}` : 'Java';
}
