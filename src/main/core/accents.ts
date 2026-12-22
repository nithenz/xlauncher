import type { Settings } from '../../shared/types';

/** The theme that comes closest to each color there used to be. Black and white is the usual theme without adaptive colors. */
const THEMES: Record<string, Settings['libraryTheme']> = { mono: 'worlds', lime: 'overworld', orange: 'nether', blue: 'end' };

/** What to use for someone who picked an accent color before the themes replaced them. Nothing if they never picked one. */
export function fromAccent(accent: unknown): Partial<Pick<Settings, 'adaptiveColors' | 'libraryTheme'>> {
  const libraryTheme = typeof accent === 'string' && Object.hasOwn(THEMES, accent) ? THEMES[accent] : undefined;
  return libraryTheme ? { adaptiveColors: false, libraryTheme } : {};
}
