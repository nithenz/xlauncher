import { afterEach, describe, expect, it, vi } from 'vitest';
import { fromDetails, project } from '../src/main/core/modrinth';

const sodium = {
  id: 'AANobbMI',
  slug: 'sodium',
  project_type: 'mod',
  title: 'Sodium',
  description: 'The fastest and most compatible rendering optimization mod for Minecraft.',
  icon_url: 'https://cdn.modrinth.com/data/AANobbMI/icon.png',
  downloads: 90_000_000,
  categories: ['optimization'],
  loaders: ['fabric', 'neoforge', 'quilt'],
  game_versions: ['1.16.3', '1.21.3', '1.21.4', '25w02a'],
};

afterEach(() => vi.unstubAllGlobals());

describe('a project by its name', () => {
  it('comes out as it would from a search, but without an author', () => {
    expect(fromDetails(sodium)).toMatchObject({
      id: 'AANobbMI', slug: 'sodium', type: 'mod', title: 'Sodium', author: '', downloads: 90_000_000,
      categories: ['optimization'], loaders: ['fabric', 'neoforge'], mc: '1.21.4',
    });
  });

  it('is refused when it is of a kind that can not be installed', () => {
    expect(() => fromDetails({ ...sodium, title: 'Plug', project_type: 'plugin' })).toThrow("Plug is a plugin, which XLauncher can't install.");
  });

  it('is asked for by the name as it was typed, made safe for an address', async () => {
    const fetch = vi.fn(async () => Response.json(sodium));
    vi.stubGlobal('fetch', fetch);
    expect((await project(' sodium ')).id).toBe('AANobbMI');
    await project('../version/x?y');
    expect(fetch.mock.calls.map(([url]: unknown[]) => url)).toEqual([
      'https://api.modrinth.com/v2/project/sodium',
      'https://api.modrinth.com/v2/project/..%2Fversion%2Fx%3Fy',
    ]);
  });

  it('says so when Modrinth has none by that name', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    await expect(project('sodiun')).rejects.toThrow('Modrinth has no project called sodiun.');
    await expect(project('  ')).rejects.toThrow('Say which project');
  });
});
