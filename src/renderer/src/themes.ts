import { LIBRARY_THEMES, type LibraryTheme } from '@shared/types';
import { SCENE_COLORS, type Picture } from './chunk';

/** A color for the light theme and one for the dark theme. */
type Pair = [light: string, dark: string];

/** What a theme of the library looks like. */
export interface LibraryLook {
  name: string;
  /** The worlds it shows, the one in front first. Without them, it shows the worlds that were played last. */
  art?: [Picture, Picture, Picture];
  /** The color it lends to the interface. Without one, that is the color of the last played world, or black and white without adaptive colors. */
  color?: Pair;
  /** A second color for the light behind the worlds. */
  light?: Pair;
}

export const LIBRARY_LOOKS: Record<LibraryTheme, LibraryLook> = {
  worlds: { name: 'Your worlds' },
  end: { name: 'The End', art: ['end', 'endcity', 'endisles'], color: SCENE_COLORS.end, light: ['#6a3fd6', '#8f6bff'] },
  nether: { name: 'The Nether', art: ['nether', 'fortress', 'warped'], color: SCENE_COLORS.nether, light: ['#b3202a', '#ff4d5e'] },
  overworld: { name: 'Overworld', art: ['meadow', 'snow', 'desert'], color: SCENE_COLORS.meadow, light: ['#1d6fb8', '#6db8f2'] },
};

/** The saved theme, or the usual one if this version doesn't know it. */
export const knownTheme = (theme: LibraryTheme): LibraryTheme => (LIBRARY_THEMES.includes(theme) ? theme : 'worlds');
export const lookOf = (theme: LibraryTheme): LibraryLook => LIBRARY_LOOKS[knownTheme(theme)];

export const lightDark = ([light, dark]: Pair) => `light-dark(${light}, ${dark})`;
