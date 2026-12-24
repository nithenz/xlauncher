import { LIBRARY_THEMES, WINDOW_SIZE, type Settings } from './types';

/** The settings that are one of a few words, with the words. */
export const CHOICES = {
  mode: ['default', 'advanced'],
  theme: ['system', 'light', 'dark'],
  corners: ['squared', 'rounded'],
  view: ['world', 'grid'],
  libraryTheme: LIBRARY_THEMES,
  sort: ['played', 'created', 'opened', 'version'],
  group: ['played', 'loader', 'version', 'none'],
} as const satisfies { [K in keyof Settings]?: readonly Settings[K][] };

/**
 * Whether a setting can take a value, going by the value it starts out with. Anything else is something
 * the window couldn't show, and now that other programs can change settings too, it has to be checked.
 */
export function settingFits(key: string, value: unknown, usual: unknown): boolean {
  if (typeof value !== typeof usual || Array.isArray(value) !== Array.isArray(usual)) return false;
  if (Object.hasOwn(CHOICES, key)) return (CHOICES[key as keyof typeof CHOICES] as readonly unknown[]).includes(value);
  if (key === 'window') return WINDOW_SIZE.test(value as string);
  // An id as Anthropic writes them, such as "claude-opus-5-6". Whether there is such a model, only Anthropic can say.
  if (key === 'studioModel') return /^[a-z0-9][a-z0-9._:@-]{2,99}$/i.test(value as string);
  if (key === 'ram') return Number.isFinite(value) && (value as number) >= 1 && (value as number) <= 64;
  if (Array.isArray(value)) return value.every((item) => typeof item === 'string');
  return true;
}
