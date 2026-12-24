import { describe, expect, it } from 'vitest';
import { settingFits } from '../src/shared/settings';

describe('a value for a setting', () => {
  it('has to be of the kind the setting starts out with', () => {
    expect(settingFits('compact', true, false)).toBe(true);
    expect(settingFits('compact', 'true', false)).toBe(false);
    expect(settingFits('jvmArgs', '-Xss4m', '')).toBe(true);
    expect(settingFits('starredVersions', ['1.21.4'], [])).toBe(true);
    expect(settingFits('starredVersions', '1.21.4', [])).toBe(false);
    expect(settingFits('starredVersions', [1], [])).toBe(false);
  });

  it('has to be one of the words, where the setting is one of a few', () => {
    expect(settingFits('theme', 'light', 'dark')).toBe(true);
    expect(settingFits('theme', 'purple', 'dark')).toBe(false);
    expect(settingFits('mode', 'advanced', 'default')).toBe(true);
    expect(settingFits('libraryTheme', 'nether', 'worlds')).toBe(true);
    expect(settingFits('group', 'colour', 'played')).toBe(false);
  });

  it('has to be a size the game window can have, and memory a computer can have', () => {
    expect(settingFits('window', '1280x720', 'default')).toBe(true);
    expect(settingFits('window', 'fullscreen', 'default')).toBe(true);
    expect(settingFits('window', 'huge', 'default')).toBe(false);
    expect(settingFits('ram', 8, 4)).toBe(true);
    expect(settingFits('ram', 0, 4)).toBe(false);
    expect(settingFits('ram', 900, 4)).toBe(false);
    expect(settingFits('ram', Number.NaN, 4)).toBe(false);
  });

  it('has to look like the id of a model, where the setting is the model Studio asks', () => {
    expect(settingFits('studioModel', 'claude-opus-5-6', 'claude-opus-5-6')).toBe(true);
    expect(settingFits('studioModel', 'us.anthropic.claude-sonnet-5-6-v1:0', 'claude-opus-5-6')).toBe(true);
    expect(settingFits('studioModel', '', 'claude-opus-5-6')).toBe(false);
    expect(settingFits('studioModel', 'claude opus', 'claude-opus-5-6')).toBe(false);
    expect(settingFits('studioModel', 'x'.repeat(200), 'claude-opus-5-6')).toBe(false);
    expect(settingFits('studioModel', 56, 'claude-opus-5-6')).toBe(false);
  });

  it('is not taken in by the names every object has', () => {
    expect(settingFits('constructor', 'x', 'y')).toBe(true);
    expect(settingFits('toString', 'x', undefined)).toBe(false);
  });
});
