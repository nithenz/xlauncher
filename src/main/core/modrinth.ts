import type { ContentKind, Loader, Project, ProjectType, SearchQuery, SearchResult } from '@shared/types';
import { LOADERS, SCENES, type Scene } from '@shared/types';
import { fetchJson, HttpError } from './http';

const API = 'https://api.modrinth.com/v2';

let agent = 'XLauncher';
export const setUserAgent = (value: string) => void (agent = value);

export interface VersionFile {
  url: string;
  filename: string;
  primary: boolean;
  size: number;
  hashes: { sha1: string; sha512: string };
}

export interface ProjectVersion {
  id: string;
  project_id: string;
  version_number: string;
  game_versions: string[];
  loaders: string[];
  files: VersionFile[];
  dependencies: { project_id: string | null; version_id: string | null; dependency_type: string }[];
}

interface Hit {
  project_id: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  icon_url?: string | null;
  downloads: number;
  categories?: string[];
  display_categories?: string[];
  versions?: string[];
}

const get = <T>(path: string, signal?: AbortSignal) =>
  fetchJson<T>(`${API}${path}`, { signal, init: { headers: { 'User-Agent': agent } } });

const post = <T>(path: string, body: unknown) =>
  fetchJson<T>(`${API}${path}`, {
    init: {
      method: 'POST',
      headers: { 'User-Agent': agent, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  });

const THEMES: [Scene, RegExp][] = [
  ['cherry', /cherry|petal|blossom|sakura/],
  ['mush', /mushroom|spore|fung|mycel/],
  ['geode', /amethyst|geode|crystal|cave|deep dark|underground/],
  ['jungle', /jungle|temple|dinosaur|jurassic/],
  ['sky', /skyblock|sky ?factory|floating|island in the sky|one ?block/],
  ['ocean', /ocean|sea\b|sail|pirate|island|ship/],
  ['desert', /desert|sand|dune|wasteland|egypt/],
  ['snow', /snow|winter|frost|\bice\b|frozen|christmas/],
  ['nether', /nether|hell|inferno|ember|demon/],
  ['end', /\bend\b|dragon|void|space|galax|cosmic/],
  ['mesa', /steam|train|belts|brass|create|engineer|factory|automation|industr/],
  ['city', /city|modern|urban|zombie|apocalypse|tech/],
  ['retro', /medieval|castle|rpg|dungeon|classic|old|quest|magic/],
  ['meadow', /vanilla|farm|cozy|cottage|nature|village/],
];

/** Picks a world picture that suits a project. The same project always gets the same one. */
export function sceneFor(name: string, about = ''): Scene {
  const themed = [name, about].map((text) => THEMES.find(([, words]) => words.test(text.toLowerCase()))).find((t) => t);
  if (themed) return themed[0];
  let hash = 2166136261;
  for (const c of name) hash = Math.imul(hash ^ c.codePointAt(0)!, 16777619);
  return SCENES[((hash ^ (hash >>> 15)) >>> 0) % SCENES.length]!;
}

const RELEASE = /^\d+\.\d+(\.\d+)?$/;

export function buildSearch(query: SearchQuery): string {
  const facets: string[][] = [[`project_type:${query.type}`]];
  if (query.mc) facets.push([`versions:${query.mc}`]);
  if (query.loader && query.loader !== 'vanilla' && (query.type === 'mod' || query.type === 'modpack')) {
    facets.push([`categories:${query.loader}`]);
  }
  if (query.categories.length) facets.push(query.categories.map((c) => `categories:${c}`));
  const params = new URLSearchParams({
    query: query.text.trim(),
    facets: JSON.stringify(facets),
    index: query.sort,
    offset: String(query.offset),
    limit: '20',
  });
  return `/search?${params}`;
}

export async function search(query: SearchQuery): Promise<SearchResult> {
  const { hits, total_hits } = await get<{ hits: Hit[]; total_hits: number }>(buildSearch(query));
  return {
    total: total_hits,
    hits: hits.map((h): Project => {
      const tags = h.categories ?? [];
      return {
        id: h.project_id,
        slug: h.slug,
        type: query.type,
        title: h.title,
        about: h.description,
        author: h.author,
        icon: h.icon_url ?? undefined,
        downloads: h.downloads,
        categories: (h.display_categories ?? tags).filter((c) => !LOADERS.includes(c as Loader) && c !== 'quilt'),
        loaders: tags.filter((c) => LOADERS.includes(c as Loader)),
        mc: query.mc ?? h.versions?.filter((v) => RELEASE.test(v)).at(-1),
        scene: sceneFor(h.title, h.description),
      };
    }),
  };
}

interface Details {
  id: string;
  slug: string;
  project_type: string;
  title: string;
  description: string;
  icon_url?: string | null;
  downloads: number;
  categories?: string[];
  loaders?: string[];
  game_versions?: string[];
}

const TYPES: ProjectType[] = ['modpack', 'mod', 'resourcepack', 'shader'];

export function fromDetails(d: Details): Project {
  const type = TYPES.find((t) => t === d.project_type);
  if (!type) throw new Error(`${d.title} is a ${d.project_type}, which XLauncher can't install.`);
  return {
    id: d.id,
    slug: d.slug,
    type,
    title: d.title,
    about: d.description,
    author: '',
    icon: d.icon_url ?? undefined,
    downloads: d.downloads,
    categories: (d.categories ?? []).filter((c) => !LOADERS.includes(c as Loader) && c !== 'quilt'),
    loaders: (d.loaders ?? []).filter((l) => LOADERS.includes(l as Loader)),
    mc: d.game_versions?.filter((v) => RELEASE.test(v)).at(-1),
    scene: sceneFor(d.title, d.description),
  };
}

/** One project, by its id or by the name in its address. */
export async function project(ref: string): Promise<Project> {
  if (typeof ref !== 'string' || !ref.trim()) throw new Error('Say which project: its id, or the name in its address on Modrinth.');
  try {
    return fromDetails(await get<Details>(`/project/${encodeURIComponent(ref.trim())}`));
  } catch (error) {
    throw error instanceof HttpError && error.status === 404 ? new Error(`Modrinth has no project called ${ref.trim()}.`) : error;
  }
}

/** The loader names Modrinth files each kind of content under. */
export function loadersFor(type: ProjectType | ContentKind, loader?: Loader): string[] | undefined {
  if (type === 'mod' || type === 'modpack') return loader && loader !== 'vanilla' ? [loader] : undefined;
  if (type === 'shader') return ['iris', 'optifine'];
  return undefined;
}

/** Newest first. */
export function projectVersions(project: string, loaders?: string[], mc?: string): Promise<ProjectVersion[]> {
  const params = new URLSearchParams();
  if (loaders) params.set('loaders', JSON.stringify(loaders));
  if (mc) params.set('game_versions', JSON.stringify([mc]));
  return get(`/project/${encodeURIComponent(project)}/version?${params}`);
}

export const version = (id: string) => get<ProjectVersion>(`/version/${encodeURIComponent(id)}`);

export const versionsByHash = (hashes: string[]) =>
  post<Record<string, ProjectVersion>>('/version_files', { hashes, algorithm: 'sha1' });

export const latestByHash = (hashes: string[], loaders: string[] | undefined, mc: string) =>
  post<Record<string, ProjectVersion>>('/version_files/update', {
    hashes,
    algorithm: 'sha1',
    ...(loaders ? { loaders } : {}),
    game_versions: [mc],
  });

export const projects = (ids: string[]) =>
  get<{ id: string; title: string; description: string }[]>(`/projects?ids=${encodeURIComponent(JSON.stringify(ids))}`);

export const primaryFile = (v: ProjectVersion): VersionFile => {
  const file = v.files.find((f) => f.primary) ?? v.files[0];
  if (!file) throw new Error('Modrinth has no file for that version.');
  return file;
};
