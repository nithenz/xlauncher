import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { STUDIO_KINDS, type Instance, type NewStudioProject, type StudioProject, type StudioRun } from '@shared/types';
import { plainName, readJson, writeJson } from '../files';
import { paths } from '../paths';
import * as fabric from './fabric';

/** The mod's id is also part of its Java package, and these words can't be. */
const RESERVED = new Set([
  'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const', 'continue', 'default', 'do', 'double',
  'else', 'enum', 'extends', 'false', 'final', 'finally', 'float', 'for', 'goto', 'if', 'implements', 'import', 'instanceof', 'int',
  'interface', 'long', 'native', 'new', 'null', 'package', 'private', 'protected', 'public', 'return', 'short', 'static', 'strictfp',
  'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'true', 'try', 'void', 'volatile', 'while',
]);

/** What the game will know a mod with this name by: lower case letters, digits and underscores, starting with a letter. */
export function modIdFor(name: string): string {
  // Letters with marks on them lose the marks: "é" is taken for "e".
  let id = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48).replace(/_+$/, '');
  if (!/^[a-z]/.test(id)) id = id ? `mod_${id}` : 'mod';
  if (id.length < 2 || RESERVED.has(id)) id += '_mod';
  return id;
}

export const folder = (id: string) => join(paths.studio, plainName(id));
const detailsFile = (id: string) => join(folder(id), 'project.json');
const runsFile = (id: string) => join(folder(id), 'ai.json');
/** How many of a project's requests to the AI are kept. */
const RUNS_KEPT = 20;

/** A project as it is saved: without where it is, which is wherever its file was found. */
type Saved = Omit<StudioProject, 'folder'>;

async function read(id: string): Promise<StudioProject | undefined> {
  const saved = await readJson<Saved>(detailsFile(id));
  const whole = !!saved && saved.id === id && typeof saved.modId === 'string' && typeof saved.instanceId === 'string';
  return whole ? { ...saved, folder: folder(id) } : undefined;
}

const save = ({ folder: _, ...saved }: StudioProject) => writeJson(detailsFile(saved.id), saved satisfies Saved);

/** Every project, the newest first. */
export async function listProjects(): Promise<StudioProject[]> {
  const folders = await readdir(paths.studio, { withFileTypes: true }).catch(() => []);
  const all = await Promise.all(folders.filter((f) => f.isDirectory()).map((f) => read(f.name)));
  return all.filter((project) => project !== undefined).sort((a, b) => b.created - a.created);
}

export async function getProject(id: string): Promise<StudioProject> {
  const project = typeof id === 'string' && /^[\w-]+$/.test(id) ? await read(id) : undefined;
  if (!project) throw new Error('That project no longer exists.');
  return project;
}

/** Why Studio can't make something for an instance, or nothing when it can. One loader and one era so far, more to come. */
export const cannotBuild = (instance: Pick<Instance, 'name' | 'mc' | 'loader'>) => fabric.cannotBuild(instance);

/** What the AI is told about making something of this project's kind. One kind and one way of building so far. */
export const guide = (_project: Pick<StudioProject, 'kind'>) => fabric.GUIDE;
/** Where the project's own code goes, for the AI to know. */
export const packageOf = fabric.packageOf;

/** Makes a project with a mod in it that does nothing yet, but builds and loads. */
export async function createProject(input: NewStudioProject, instance: Instance): Promise<StudioProject> {
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 60) : '';
  if (!name) throw new Error('Give it a name.');
  const kind = input.kind ?? 'mod';
  if (!STUDIO_KINDS.includes(kind)) throw new Error(`Studio can't make a ${String(kind)} yet.`);
  const cannot = cannotBuild(instance);
  if (cannot) throw new Error(cannot);
  const modId = modIdFor(name);
  const id = `${modId.replaceAll('_', '-')}-${randomBytes(3).toString('hex')}`;
  const project: StudioProject = { id, name, kind, modId, instanceId: instance.id, created: Date.now(), folder: folder(id) };
  for (const file of fabric.scaffold(project)) {
    const path = join(project.folder, file.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, file.text);
  }
  await save(project);
  return project;
}

export async function markBuilt(id: string, ok: boolean): Promise<StudioProject> {
  const project = { ...(await getProject(id)), built: { at: Date.now(), ok } };
  await save(project);
  return project;
}

export const deleteProject = (id: string) => rm(folder(id), { recursive: true, force: true });

/** The name the built mod has in an instance. Always the same one, so a new build takes the place of the last. */
export const fileName = (project: Pick<StudioProject, 'modId'>) => `${project.modId}-studio.jar`;

/** Puts a built mod into an instance's mods, switched on. Resolves to the file's name there. */
export async function install(jar: string, mods: string, project: Pick<StudioProject, 'modId'>): Promise<string> {
  const name = fileName(project);
  await mkdir(mods, { recursive: true });
  await rm(join(mods, `${name}.disabled`), { force: true });
  await copyFile(jar, join(mods, name));
  return name;
}

/** What the AI was asked for in a project and how each went, the oldest first. */
export async function pastRuns(id: string): Promise<StudioRun[]> {
  const saved = await readJson<{ runs?: StudioRun[] }>(runsFile(id));
  const runs = Array.isArray(saved?.runs) ? saved.runs : [];
  return runs.filter((run) => typeof run?.id === 'string' && typeof run.prompt === 'string' && typeof run.answer === 'string' && Array.isArray(run.steps));
}

/** Writes a run down in its project's folder, once it is over. */
export async function keepRun(run: StudioRun): Promise<void> {
  const runs = [...(await pastRuns(run.projectId)).filter((past) => past.id !== run.id), run].slice(-RUNS_KEPT);
  await writeJson(runsFile(run.projectId), { runs });
}
