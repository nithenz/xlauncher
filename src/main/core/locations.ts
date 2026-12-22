import { join } from 'node:path';
import type { Instance, InstancePath } from '@shared/types';
import { FOLDERS } from './content';
import { exists } from './files';
import { backups, detailsFile, folder, gameDir } from './instances';
import { installedId } from './loaders';
import { paths } from './paths';

type Entry = [id: string, label: string, path: string];

/** Where an instance keeps its things, and the shared folders it runs from. */
export async function instancePaths(instance: Instance): Promise<InstancePath[]> {
  const { id, mc, loader } = instance;
  const game = gameDir(id);
  const modded = loader !== 'vanilla';
  const version = await installedId(instance);

  const folders: Entry[] = [
    ['instance', 'Instance', folder(id)],
    ['game', 'Game', game],
    ...(modded ? [['mods', 'Mods', join(game, FOLDERS.mod)], ['config', 'Mod settings', join(game, 'config')]] satisfies Entry[] : []),
    ['resourcepacks', 'Resource packs', join(game, FOLDERS.resourcepack)],
    ['shaderpacks', 'Shaders', join(game, FOLDERS.shader)],
    ['saves', 'Worlds', join(game, 'saves')],
    ['backups', 'World backups', backups(id)],
    ['screenshots', 'Screenshots', join(game, 'screenshots')],
    ['logs', 'Logs', join(game, 'logs')],
    ['crashes', 'Crash reports', join(game, 'crash-reports')],
  ];
  const files: Entry[] = [
    ['options', 'Game options', join(game, 'options.txt')],
    ['servers', 'Server list', join(game, 'servers.dat')],
    ['details', 'Instance settings', detailsFile(id)],
  ];
  const shared: Entry[] = [
    ['version', `Minecraft ${mc}`, join(paths.versions, mc)],
    ...(version && version !== mc ? [['loader', 'Mod loader', join(paths.versions, version)]] satisfies Entry[] : []),
    ['libraries', 'Libraries', paths.libraries],
    ['assets', 'Assets', paths.assets],
  ];

  const check = (entries: Entry[], kind: InstancePath['kind'], common = false) =>
    entries.map(async ([key, label, path]): Promise<InstancePath> => ({ id: key, label, path, kind, shared: common, exists: await exists(path) }));
  return Promise.all([...check(folders, 'folder'), ...check(files, 'file'), ...check(shared, 'folder', true)]);
}
