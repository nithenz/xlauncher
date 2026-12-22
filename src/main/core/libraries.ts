import { stat } from 'node:fs/promises';
import type { GameLibrary, Instance, LibraryList } from '@shared/types';
import { LOADER_NAMES } from '@shared/types';
import { readJson } from './files';
import { targetFor } from './java';
import { LEGACYFIX, legacyFix, swapsColors } from './legacyfix';
import { installedId } from './loaders';
import { planLibraries, resolveVersion, type PlannedLibrary, type VersionJson } from './meta';
import { paths } from './paths';

/** Every library an instance starts with on this computer, by name. */
export async function instanceLibraries(instance: Instance): Promise<LibraryList> {
  const { mc, loader } = instance;
  const vanilla = loader === 'vanilla';
  const base = await resolveVersion(mc);
  const modded = vanilla ? undefined : await installedId(instance);
  const added = modded ? await readJson<VersionJson>(paths.versionJson(modded)) : undefined;
  const version = modded && added ? await resolveVersion(modded) : base;

  const target = await targetFor(base);
  const own = new Set(added && planLibraries(added, target).libraries.map((l) => l.path));
  const planned: (PlannedLibrary & { from: string })[] = planLibraries(version, target).libraries
    .map((l) => ({ ...l, from: own.has(l.path) ? LOADER_NAMES[loader] : 'Minecraft' }));
  if (swapsColors(base)) planned.push({ ...legacyFix(), name: LEGACYFIX, from: 'XLauncher' });

  // Some versions list the same file more than once.
  const unique = [...new Map(planned.map((l) => [l.path, l])).values()];
  const libraries = await Promise.all(unique.map(async ({ name: id, path, size, from }): Promise<GameLibrary> => {
    const [group = '', name = '', version = '', classifier] = id.split('@')[0]!.split(':');
    const file = await stat(path).catch(() => undefined);
    return { id, group, name, version, classifier, from, path, size: file?.size ?? size, exists: !!file };
  }));
  libraries.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { libraries, complete: vanilla || !!added };
}
