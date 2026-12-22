import type { Stats } from 'node:fs';
import { copyFile, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { ContentItem, ContentKind, Instance } from '@shared/types';
import { eachLimit, exists, hashFile, hashFolder, plainName, readJson, writeJson } from './files';
import { ensureFiles } from './http';
import { contentFile, gameDir } from './instances';
import * as modrinth from './modrinth';
import { openZip } from './zip';

export const FOLDERS: Record<ContentKind, string> = { mod: 'mods', resourcepack: 'resourcepacks', shader: 'shaderpacks' };
const OFF = '.disabled';

interface LocalInfo {
  sha1: string;
  name: string;
  about: string;
  version: string;
}
interface Known {
  projectId: string;
  title: string;
  about: string;
  version: string;
}

const known = (id: string) => readJson<Record<string, Known>>(contentFile(id)).then((k) => k ?? {});
const tidy = (text: unknown) => (typeof text === 'string' ? text.replace(/§./g, '').replace(/\s+/g, ' ').trim() : '');

const tomlValue = (toml: string, key: string) => {
  const match = new RegExp(`^\\s*${key}\\s*=\\s*(?:'''([\\s\\S]*?)'''|"""([\\s\\S]*?)"""|"((?:[^"\\\\]|\\\\.)*)"|'([^']*)')`, 'm').exec(toml);
  return match ? (match[1] ?? match[2] ?? match[3]?.replace(/\\(.)/g, '$1') ?? match[4] ?? '') : '';
};

/** Reads a mod's own description of itself. Every loader keeps it in a different place. */
export async function describe(path: string): Promise<Omit<LocalInfo, 'sha1'>> {
  const file = basename(path).replace(OFF, '');
  const fallback = { name: file.replace(/\.(jar|zip)$/i, ''), about: '', version: '' };
  if ((await stat(path)).isDirectory()) return fallback;
  const zip = await openZip(path).catch(() => undefined);
  if (!zip) return fallback;
  const read = async (name: string) => (zip.has(name) ? (await zip.read(name)).toString('utf8') : undefined);
  try {
    const fabric = await read('fabric.mod.json');
    if (fabric) {
      // Some authors leave raw line breaks inside strings, which strict JSON refuses.
      const json = JSON.parse(fabric.replace(/[\r\n\t]+/g, ' ')) as Record<string, unknown>;
      return { name: tidy(json.name) || tidy(json.id) || fallback.name, about: tidy(json.description), version: tidy(json.version) };
    }
    const toml = (await read('META-INF/neoforge.mods.toml')) ?? (await read('META-INF/mods.toml'));
    if (toml) {
      const mod = toml.slice(Math.max(0, toml.indexOf('[[mods]]')));
      let version = tidy(tomlValue(mod, 'version'));
      if (version.includes('${')) {
        version = /^Implementation-Version:\s*(.+)$/m.exec((await read('META-INF/MANIFEST.MF')) ?? '')?.[1]?.trim() ?? '';
      }
      return { name: tidy(tomlValue(mod, 'displayName')) || fallback.name, about: tidy(tomlValue(mod, 'description')), version };
    }
    const old = await read('mcmod.info');
    if (old) {
      const json = JSON.parse(old.replace(/[\r\n\t]+/g, ' ')) as { modList?: unknown[] } | unknown[];
      const mod = ((Array.isArray(json) ? json : json.modList)?.[0] ?? {}) as Record<string, unknown>;
      const version = tidy(mod.version);
      return { name: tidy(mod.name) || fallback.name, about: tidy(mod.description), version: version.includes('${') ? '' : version };
    }
    const pack = await read('pack.mcmeta');
    if (pack) {
      const about = (JSON.parse(pack) as { pack?: { description?: unknown } }).pack?.description;
      return { ...fallback, about: tidy(about) };
    }
  } catch {
    // Unreadable metadata only costs the nicer name.
  } finally {
    zip.close();
  }
  return fallback;
}

/** Keeps what was read from a file until the file changes. Asking twice at once reads it once. */
function perFile<T>(read: (path: string, info: Stats) => Promise<T>): (path: string) => Promise<T> {
  const kept = new Map<string, Promise<T>>();
  return async (path) => {
    const info = await stat(path);
    const key = `${path}|${info.mtimeMs}|${info.size}`;
    const cached = kept.get(key);
    if (cached) return cached;
    const fresh = read(path, info);
    kept.set(key, fresh);
    fresh.catch(() => kept.delete(key));
    return fresh;
  };
}

const inspect = perFile(async (path, info): Promise<LocalInfo> => ({
  ...(await describe(path)),
  sha1: info.isDirectory() ? '' : await hashFile(path),
}));
/** Apart from the SHA-1, which is there for Modrinth, so only what needs it takes the time. */
const sha256 = perFile((path) => hashFile(path, 'sha256'));

const dirOf = (id: string, kind: ContentKind) => join(gameDir(id), FOLDERS[kind]);

type Found = ContentItem & { sha1: string };

async function scan(id: string, kind: ContentKind): Promise<Found[]> {
  const dir = dirOf(id, kind);
  const wanted = kind === 'mod' ? /\.jar(\.disabled)?$/i : /\.zip(\.disabled)?$/i;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const remote = await known(id);
  const items = await Promise.all(
    entries
      .filter((e) => wanted.test(e.name) || (kind !== 'mod' && e.isDirectory()))
      .map(async (entry): Promise<Found> => {
        const info = await inspect(join(dir, entry.name));
        const match = remote[info.sha1];
        return {
          file: entry.name.replace(/\.disabled$/, ''),
          kind,
          name: match?.title || info.name,
          about: match?.about || info.about,
          version: match?.version || info.version,
          enabled: !entry.name.endsWith(OFF),
          source: match ? 'Modrinth' : 'Local file',
          projectId: match?.projectId,
          sha1: info.sha1,
        };
      }),
  );
  return items.sort((a, b) => a.name.localeCompare(b.name));
}

const strip = ({ sha1: _sha1, ...item }: Found): ContentItem => item;

export const listContent = async (id: string, kind: ContentKind) => (await scan(id, kind)).map(strip);

/** A SHA-256 for the contents of each file or folder that is switched on. */
export async function enabledHashes(id: string, kind: ContentKind): Promise<string[]> {
  const on = (await scan(id, kind)).filter((i) => i.enabled);
  const hashes: string[] = [];
  await eachLimit(on, 8, async ({ file, sha1 }, i) => {
    const path = join(dirOf(id, kind), file);
    // Only folders come without a SHA-1.
    hashes[i] = await (sha1 ? sha256(path) : hashFolder(path));
  });
  return hashes;
}

/** Asks Modrinth which files it knows and which of them have something newer. */
export async function checkUpdates(instance: Instance, kind: ContentKind): Promise<ContentItem[]> {
  const items = await scan(instance.id, kind);
  const hashes = items.map((i) => i.sha1).filter(Boolean);
  if (!hashes.length) return items.map(strip);

  const remote = await known(instance.id);
  const unknown = hashes.filter((h) => !remote[h]);
  if (unknown.length) {
    const versions = await modrinth.versionsByHash(unknown);
    const ids = [...new Set(Object.values(versions).map((v) => v.project_id))];
    const details = ids.length ? await modrinth.projects(ids) : [];
    for (const [hash, v] of Object.entries(versions)) {
      const project = details.find((p) => p.id === v.project_id);
      remote[hash] = { projectId: v.project_id, title: project?.title ?? '', about: project?.description ?? '', version: v.version_number };
    }
    await writeJson(contentFile(instance.id), remote);
  }

  const latest = await modrinth.latestByHash(hashes, modrinth.loadersFor(kind, instance.loader), instance.mc);
  return (await scan(instance.id, kind)).map((item) => {
    const next = latest[item.sha1];
    const newer = next && !next.files.some((f) => f.hashes.sha1 === item.sha1);
    return strip({ ...item, update: newer ? { versionId: next.id, version: next.version_number } : undefined });
  });
}

async function find(id: string, kind: ContentKind, file: string): Promise<{ path: string; enabled: boolean }> {
  const path = join(dirOf(id, kind), plainName(file));
  if (await exists(path)) return { path, enabled: true };
  if (await exists(path + OFF)) return { path: path + OFF, enabled: false };
  throw new Error('That file is gone.');
}

export async function toggleContent(id: string, kind: ContentKind, file: string, on: boolean): Promise<void> {
  const { path, enabled } = await find(id, kind, file);
  if (enabled !== on) await rename(path, on ? path.slice(0, -OFF.length) : path + OFF);
}

export const removeContent = async (id: string, kind: ContentKind, file: string) =>
  rm((await find(id, kind, file)).path, { recursive: true, force: true });

export async function updateContent(instance: Instance, kind: ContentKind, files: string[]): Promise<void> {
  const items = (await checkUpdates(instance, kind)).filter((i) => i.update && files.includes(i.file));
  for (const item of items) {
    const { path, enabled } = await find(instance.id, kind, item.file);
    const next = modrinth.primaryFile(await modrinth.version(item.update!.versionId));
    const to = join(dirOf(instance.id, kind), plainName(next.filename)) + (enabled ? '' : OFF);
    await ensureFiles([{ urls: [next.url], path: to, sha512: next.hashes.sha512, size: next.size }]);
    if (to !== path) await rm(path, { recursive: true, force: true });
  }
}

export async function installedProjects(id: string): Promise<string[]> {
  const remote = await known(id);
  const items = (await Promise.all((Object.keys(FOLDERS) as ContentKind[]).map((k) => scan(id, k)))).flat();
  return [...new Set(items.map((i) => remote[i.sha1]?.projectId).filter((p) => p !== undefined))];
}

/** Installs a project and whatever it cannot run without. */
export async function installProject(
  instance: Instance,
  kind: ContentKind,
  projectId: string,
  options: { signal?: AbortSignal; onProgress?: (pct: number) => void } = {},
): Promise<void> {
  const loaders = modrinth.loadersFor(kind, instance.loader);
  if (kind === 'mod' && !loaders) throw new Error(`${instance.name} has no mod loader, so it can't run mods.`);
  const have = new Set(await installedProjects(instance.id));
  const chosen = new Map<string, modrinth.ProjectVersion>();

  const add = async (id: string, versionId?: string | null) => {
    if (have.has(id) || chosen.has(id)) return;
    const v = versionId ? await modrinth.version(versionId) : (await modrinth.projectVersions(id, loaders, instance.mc))[0];
    if (!v) {
      throw new Error(id === projectId
        ? `There is no build for Minecraft ${instance.mc}${loaders && kind === 'mod' ? ` with ${loaders[0]}` : ''}.`
        : 'Something it depends on has no build for this version.');
    }
    chosen.set(id, v);
    for (const d of v.dependencies) {
      if (d.dependency_type !== 'required') continue;
      const dependency = d.project_id ?? (d.version_id ? (await modrinth.version(d.version_id)).project_id : null);
      if (dependency) await add(dependency, d.version_id);
    }
  };
  await add(projectId);

  const versions = [...chosen.values()];
  const files = versions.map(modrinth.primaryFile);
  const total = files.reduce((n, f) => n + f.size, 0) || 1;
  await ensureFiles(
    files.map((f) => ({
      urls: [f.url],
      path: join(dirOf(instance.id, kind), plainName(f.filename)),
      sha512: f.hashes.sha512,
      size: f.size,
    })),
    { signal: options.signal, background: true, onProgress: (_, bytes) => options.onProgress?.(Math.floor((bytes / total) * 100)) },
  );

  const details = versions.length ? await modrinth.projects([...chosen.keys()]).catch(() => []) : [];
  const remote = await known(instance.id);
  versions.forEach((v, i) => {
    const project = details.find((p) => p.id === v.project_id);
    remote[files[i]!.hashes.sha1] = {
      projectId: v.project_id, title: project?.title ?? '', about: project?.description ?? '', version: v.version_number,
    };
  });
  await writeJson(contentFile(instance.id), remote);
}

export async function copyIn(files: string[], folder: string): Promise<number> {
  await mkdir(folder, { recursive: true });
  for (const file of files) await copyFile(file, join(folder, basename(file)));
  return files.length;
}
