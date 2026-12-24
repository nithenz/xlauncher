import { afterEach, expect, it, vi } from 'vitest';
import { dateStyle, timeOfDay } from '../src/shared/dates';
import { day, dayTime, setDates } from '../src/renderer/src/format';

afterEach(() => void vi.useRealTimers());

it('takes the order of day and month and the clock from the region', () => {
  expect(dateStyle('en-US')).toEqual({ locale: 'en-US', hour12: true });
  expect(dateStyle('en-GB')).toEqual({ locale: 'en-GB', hour12: false });
  expect(dateStyle('de-DE')).toEqual({ locale: 'en-GB', hour12: false });
  expect(dateStyle('en-DE')).toEqual({ locale: 'en-GB', hour12: false });
  expect(dateStyle('en-IN')).toEqual({ locale: 'en-GB', hour12: true });
  expect(dateStyle('ja-JP')).toEqual({ locale: 'en-US', hour12: false });
});

it('follows what was changed in the system settings', () => {
  expect(dateStyle('en-US', '24')).toEqual({ locale: 'en-US', hour12: false });
  expect(dateStyle('en-GB', '12')).toEqual({ locale: 'en-GB', hour12: true });
  expect(dateStyle('en-US@rg=dezzzz')).toEqual({ locale: 'en-GB', hour12: false });
  expect(dateStyle('en-US@calendar=buddhist')).toEqual({ locale: 'en-US', hour12: true });
});

it('manages without a usable locale', () => {
  for (const system of ['', 'C', 'en']) expect(dateStyle(system)).toEqual({ locale: 'en-US', hour12: true });
});

it('writes times on either clock', () => {
  const at = (hours: number, minutes: number) => new Date(2026, 11, 23, hours, minutes).getTime();
  const times = [at(0, 9), at(3, 29), at(15, 29)];
  expect(times.map((t) => timeOfDay(t, { locale: 'en-US', hour12: true }))).toEqual(['12:09 AM', '3:29 AM', '3:29 PM']);
  expect(times.map((t) => timeOfDay(t, { locale: 'en-US', hour12: false }))).toEqual(['00:09', '03:29', '15:29']);
});

it('shows dates the way the system does', () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 23, 16) });
  const today = new Date(2026, 11, 23, 3, 29).getTime();
  const before = new Date(2025, 11, 9).getTime();
  setDates({ locale: 'en-US', hour12: true });
  expect([dayTime(today), day(before)]).toEqual(['Today, 3:29 AM', 'December 9, 2025']);
  setDates({ locale: 'en-GB', hour12: false });
  expect([dayTime(today), day(before)]).toEqual(['Today, 03:29', '9 December 2025']);
});
