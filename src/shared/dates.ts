import type { DateStyle } from './types';

/**
 * How to write dates for a system locale, such as "en-DE". The interface is in English, so only the order of day and month and
 * the clock come from the region. Someone can also have picked another clock than the usual one there.
 */
export function dateStyle(system: string, clock?: '12' | '24'): DateStyle {
  // macOS adds what was changed about a locale at its end: "en-US@rg=dezzzz" is American English with the formats of Germany.
  const [tag = '', changes = ''] = system.split('@');
  let own = 'en-US';
  try {
    const region = /\brg=([a-z]{2})zzzz/i.exec(changes)?.[1] ?? new Intl.Locale(tag).maximize().region;
    // The region's own language knows its formats. English often doesn't: "en-DE" can end up as American.
    own = `${new Intl.Locale(`und-${region}`).maximize().language}-${region}`;
  } catch {
    // Not a locale, such as "C" on Linux.
  }
  const format = new Intl.DateTimeFormat([own, 'en-GB'], { month: 'long', day: 'numeric', hour: 'numeric' });
  const order = format.formatToParts(0).map((p) => p.type);
  return {
    locale: order.indexOf('month') < order.indexOf('day') ? 'en-US' : 'en-GB',
    hour12: clock ? clock === '12' : !!format.resolvedOptions().hour12,
  };
}

/** "3:29 PM" or "15:29" */
export const timeOfDay = (ms: number, { locale, hour12 }: DateStyle) =>
  new Date(ms).toLocaleTimeString(locale, { hour: hour12 ? 'numeric' : '2-digit', minute: '2-digit', hourCycle: hour12 ? 'h12' : 'h23' });
