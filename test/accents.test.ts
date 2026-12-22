import { describe, expect, it } from 'vitest';
import { fromAccent } from '../src/main/core/accents';

describe('accents from before the themes', () => {
  it('become the closest theme, without adaptive colors', () => {
    expect(fromAccent('lime')).toEqual({ adaptiveColors: false, libraryTheme: 'overworld' });
    expect(fromAccent('orange')).toEqual({ adaptiveColors: false, libraryTheme: 'nether' });
    expect(fromAccent('blue')).toEqual({ adaptiveColors: false, libraryTheme: 'end' });
  });

  it('stay black and white when that was picked', () => {
    expect(fromAccent('mono')).toEqual({ adaptiveColors: false, libraryTheme: 'worlds' });
  });

  it('change nothing for the color of the world, for no accent, or for something else', () => {
    for (const accent of ['world', undefined, null, 1, '', 'pink', 'toString']) expect(fromAccent(accent)).toEqual({});
  });
});
