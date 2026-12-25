import { lstat, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import type { LogLine, StudioBuild, StudioOutcome, StudioProject, StudioStep, StudioTest, StudioTool, StudioWorldOutcome, StudioWorldTest } from '@shared/types';
import { describeClass } from './classfile';
import type { Decompiled } from './decompile';
import { CHAPTERS, chapterList } from './guides';
import { color, encodePng, enlarge, pngSize } from './png';
import { previewModel } from './preview';
import type { Reference } from './reference';

/**
 * Everything the AI in Studio can do. It has no shell and can't reach the network: it reads and
 * writes files in the mod's own folder, draws textures, looks things up in what the mod is built
 * against, builds, and tries the mod in the game. Whatever it sends is checked here before
 * anything happens, because it is the output of a model and not of the launcher.
 */

/** What the tools work on: one project, and the launcher's ways of building and trying it. */
export interface Workbench {
  project: StudioProject;
  build(signal: AbortSignal): Promise<StudioBuild>;
  test(signal: AbortSignal): Promise<StudioTest>;
  /** Runs the mod's tests in a world, on a server without a window. */
  worldTest(signal: AbortSignal): Promise<StudioWorldTest>;
  /** What the mod is built against, to look things up in. */
  reference(signal: AbortSignal): Promise<Reference>;
  /** The Java code of a class the mod is built against, by its path there. Nothing, when there is no such class. */
  code(path: string, signal: AbortSignal): Promise<Decompiled | undefined>;
}

export interface ToolResult {
  /** What the AI is told. */
  text: string;
  /** Pictures for it to look at, as PNG files. */
  pictures?: Buffer[];
  /** Whether it didn't work. The AI is told so, and can try something else. */
  failed?: boolean;
  /** What came of it, in a line, for the person who follows along. */
  result?: string;
  build?: StudioBuild;
  outcome?: StudioOutcome;
}

/** Something the AI asked for that can't be done. The text is for the AI. */
export class ToolError extends Error {}

/** What the launcher keeps in a project's folder for itself. The AI's file tools leave these alone. */
const OWN = new Set(['project.json', 'ai.json', 'build']);
/** The most a file can hold that the AI writes or is shown, in bytes. */
const WRITE_LIMIT = 512 * 1024;
const READ_LIMIT = 150 * 1024;
/** Code of the game is read to learn from, a method or two at a time, so less of it is shown at once. */
const CODE_LIMIT = 48 * 1024;
const PICTURE_LIMIT = 2 * 1024 ** 2;
const TEXTURE_SIDE = 512;
/** How many lines a search of the project shows. */
const SEARCH_LIMIT = 100;

/**
 * Turns a path the AI named into a real one inside the project. Refuses whatever points anywhere
 * else: a full path, "..", or a link in the folder that leads out of it.
 */
export async function inside(root: string, typed: unknown): Promise<{ path: string; name: string }> {
  if (typeof typed !== 'string' || !typed.trim()) throw new ToolError('Give the path of a file in the project, such as src/main/resources/fabric.mod.json.');
  const name = typed.trim().replace(/^\.\//, '');
  const parts = name.split('/');
  if (name.includes('\0') || name.includes('\\') || isAbsolute(name) || /^[a-z]:/i.test(name) || parts.some((part) => !part || part === '.' || part === '..')) {
    throw new ToolError(`${typed} isn't a path inside the project. Paths start in the project's folder and use forward slashes, such as src/main/java/Example.java.`);
  }
  if (OWN.has(parts[0]!)) throw new ToolError(`${parts[0]} belongs to Studio, which keeps it up to date itself. The mod's own files are under src.`);
  const path = join(root, ...parts);
  // The part of the path that exists has to be in the folder for real, not only by its name.
  const home = await realpath(root);
  for (let there = path; ; there = dirname(there)) {
    const real = await realpath(there).catch(() => undefined);
    if (!real) {
      // Not there yet, which is fine for a file that is about to be written. A link to nowhere is there, though, and would be written through.
      if ((await lstat(there).catch(() => undefined))?.isSymbolicLink()) throw new ToolError(`${typed} leads out of the project's folder.`);
      continue;
    }
    const from = relative(home, real);
    if (from === '..' || from.startsWith(`..${sep}`) || isAbsolute(from)) throw new ToolError(`${typed} leads out of the project's folder.`);
    break;
  }
  return { path, name };
}

/** The project's own files, as paths from its folder with forward slashes, and their sizes. */
async function listing(root: string, folder = ''): Promise<{ name: string; size: number }[]> {
  const entries = await readdir(join(root, folder), { withFileTypes: true }).catch(() => []);
  const files: { name: string; size: number }[] = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const name = folder ? `${folder}/${entry.name}` : entry.name;
    if (entry.name.startsWith('.') || (!folder && OWN.has(entry.name))) continue;
    if (entry.isDirectory()) files.push(...(await listing(root, name)));
    else if (entry.isFile()) files.push({ name, size: (await stat(join(root, name)).catch(() => ({ size: 0 }))).size });
  }
  return files;
}

const isText = (data: Buffer) => !data.subarray(0, 8192).includes(0);
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const logText = (line: LogLine) => `${line.time} ${line.level} ${line.text}`;

function buildText(build: StudioBuild): string {
  const found = build.problems.map((p) => `${p.file || 'the project'}${p.line ? `:${p.line}` : ''}: ${p.error ? 'error' : 'remark'}: ${p.text}`);
  return [
    build.ok ? `It built in ${build.seconds} s, and ${build.file} is in the instance's mods now.` : "It didn't build.",
    ...(build.ok && found.length ? ["The remarks are about the mod's files: what is missing or points at nothing. They don't keep it from building, but the player would see each one in the game, so fix them unless one is meant."] : []),
    ...found,
  ].join('\n');
}
const buildLine = (build: StudioBuild) => {
  const [mistakes, remarks] = [build.problems.filter((p) => p.error).length, build.problems.filter((p) => !p.error).length];
  return build.ok ? `It built${remarks ? `, with ${count(remarks, 'remark')}` : ''}` : count(mistakes, 'mistake');
};

const OUTCOMES: Record<StudioOutcome, [line: string, told: string]> = {
  loaded: ['The mod loaded', 'loaded: the game got to its title screen with the mod in its list of mods, and nothing crashed. Nobody played, so this says nothing yet about how the mod does in a world.'],
  crashed: ['The game crashed', 'crashed: the game stopped with an error while it was starting.'],
  ignored: ["The game didn't take it for a mod", "ignored: the game started fine, but the mod isn't in its list of mods. Its fabric.mod.json is the first place to look."],
  closed: ['The game closed early', 'closed: the game ended before it said whether the mod loaded.'],
  timeout: ["The game didn't say in time", "timeout: the game was still starting when the wait ran out, so it isn't known whether the mod loaded."],
};

const WORLDS: Record<StudioWorldOutcome, [line: string, told: string]> = {
  passed: ['The tests passed', 'passed: the server ran every test, and each one that has to pass did.'],
  failed: ['Tests failed', 'failed: the server ran the tests, and at least one that has to pass did not.'],
  crashed: ['The server crashed', 'crashed: the server stopped with an error before it had run the tests. Its log says why.'],
  timeout: ["The server didn't finish in time", "timeout: the server was still running when the wait ran out, so it was stopped. A test that waits for something that never comes true does this when its maxTicks is very high."],
  none: ['No tests were run', 'none: the server started and stopped fine, but ran no test of the mod. Tests are public methods marked @GameTest in classes under src/test/java.'],
};

type Input = Record<string, unknown>;
const text = (input: Input, key: string, what: string): string => {
  const value = input[key];
  if (typeof value !== 'string') throw new ToolError(`${key} is missing. It is ${what}.`);
  return value;
};
const optionalText = (input: Input, key: string): string | undefined => {
  const value = input[key];
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new ToolError(`${key} has to be text.`);
  return value;
};
const optionalLine = (input: Input, key: string): number | undefined => {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) throw new ToolError(`${key} is the number of a line, counted from 1.`);
  return value;
};

interface Spec {
  description: string;
  properties: Record<string, { type: string; description: string; items?: object; additionalProperties?: object }>;
  required: string[];
  /** What it is doing, in a few words, for the person who follows along. */
  title(input: Input): string;
  /** The file in the project it is about. */
  file?(input: Input): string | undefined;
  run(input: Input, bench: Workbench, signal: AbortSignal): Promise<ToolResult>;
}

const path = (input: Input) => (typeof input.path === 'string' ? input.path.trim().replace(/^\.\//, '') : undefined);
const named = (input: Input) => path(input) ?? 'a file';

/** What a class or a file of the game is called for short: Item.Properties, or stick.json. */
function gameName(typed: string): string {
  const clean = typed.trim();
  if (clean.includes('/') && !clean.endsWith('.class')) return clean.slice(clean.lastIndexOf('/') + 1);
  const parts = clean.replace(/\.class$/, '').split(/[/.$]/);
  // Packages are written small and classes with a capital, so the classes are what the name ends with.
  const first = parts.findIndex((part) => /^[A-Z]/.test(part));
  return parts.slice(first < 0 ? -1 : first).join('.');
}

/** Finds what the AI means in the game's files: a path as search_game gives it, or a class by the name code uses. */
async function locate(reference: Reference, typed: string): Promise<[path: string, data: Buffer] | undefined> {
  const tries = [typed];
  if (!typed.includes('/') || !/\.[a-z]+$/i.test(typed)) {
    // net.minecraft.world.item.Item.Properties is Item$Properties inside the jar.
    const parts = typed.replace(/\.class$/, '').split(/[./]/);
    for (let split = parts.length - 1; split >= 1; split--) tries.push(`${parts.slice(0, split).join('/')}/${parts.slice(split).join('$')}.class`);
    if (parts.length === 1) tries.push(`${parts[0]}.class`);
  }
  for (const candidate of tries) {
    const data = await reference.read(candidate);
    if (data) return [candidate, data];
  }
  return undefined;
}

const SPECS: Record<StudioTool, Spec> = {
  read_guide: {
    description: `Reads a chapter of Studio's guide: what a kind of thing is made of, in which order to make its parts, which of the game's own classes to read first, what to test, and what has tripped mods up before. Read the chapter before you start on something it covers. It saves most of the mistakes. The chapters:\n${chapterList()}`,
    properties: { chapter: { type: 'string', description: `The name of a chapter: ${Object.keys(CHAPTERS).join(', ')}.` } },
    required: ['chapter'],
    title: (input) => `Reading the guide on ${typeof input.chapter === 'string' ? input.chapter.trim().replaceAll('_', ' ').slice(0, 40) : 'something'}`,
    run: async (input) => {
      const name = text(input, 'chapter', 'the name of a chapter').trim().toLowerCase().replace(/[\s-]+/g, '_');
      const chapter = Object.hasOwn(CHAPTERS, name) ? CHAPTERS[name] : undefined;
      if (!chapter) throw new ToolError(`There is no chapter called ${name}. The chapters:\n${chapterList()}`);
      return { text: chapter.text, result: chapter.about };
    },
  },

  list_files: {
    description: "Lists the files of the mod's project, each with its size in bytes. Start with this when you haven't seen the project yet in this conversation, so you know what is there before you change it.",
    properties: {},
    required: [],
    title: () => "Looking at the mod's files",
    run: async (_input, { project }) => {
      const files = await listing(project.folder);
      return {
        text: files.length ? files.map((file) => `${file.name}  ${file.size}`).join('\n') : 'The project has no files yet.',
        result: count(files.length, 'file'),
      };
    },
  },

  search_files: {
    description: "Finds text in the project's own files and answers with each line that has it, as file:line: text. Use it to find where something is named or used before you change it: every place an item's id appears, every use of a method. It reads text files only, and takes the text as it is, not as a pattern.",
    properties: {
      text: { type: 'string', description: 'What to find, in any case, such as ruby_block or getBurnTime.' },
      under: { type: 'string', description: "Only files whose path starts with this, such as src/main/java or src/main/resources/data. Leave out to search everything." },
    },
    required: ['text'],
    title: (input) => `Looking for ${typeof input.text === 'string' ? input.text.trim().slice(0, 60) : 'something'} in the mod's files`,
    run: async (input, { project }) => {
      const wanted = text(input, 'text', 'what to find').trim().toLowerCase();
      if (!wanted) throw new ToolError('text is empty. It is what to find.');
      const under = optionalText(input, 'under')?.trim().replace(/^\.\//, '').replace(/\/+$/, '');
      const files = (await listing(project.folder)).filter((file) => !under || file.name === under || file.name.startsWith(`${under}/`));
      const hits: string[] = [];
      let total = 0;
      for (const file of files) {
        if (file.size > WRITE_LIMIT * 2) continue;
        const data = await readFile(join(project.folder, file.name)).catch(() => undefined);
        if (!data || !isText(data)) continue;
        for (const [at, line] of data.toString('utf8').split('\n').entries()) {
          if (!line.toLowerCase().includes(wanted)) continue;
          if (++total <= SEARCH_LIMIT) hits.push(`${file.name}:${at + 1}: ${line.trim().slice(0, 240)}`);
        }
      }
      if (!total) return { text: `No file${under ? ` under ${under}` : ' of the project'} has "${wanted}" in it.`, result: 'Nothing found' };
      return { text: [...hits, ...(total > hits.length ? [`… and ${total - hits.length} more lines. Add to the text, or name a folder, to narrow it down.`] : [])].join('\n'), result: count(total, 'line') };
    },
  },

  read_file: {
    description: 'Reads a file of the project. Text comes back as it is. A PNG texture comes back as a picture, enlarged when it is small, so you can look at it.',
    properties: {
      path: { type: 'string', description: "The file's path from the project's folder, with forward slashes, such as src/main/resources/fabric.mod.json." },
      from_line: { type: 'integer', description: 'The first line to read, counted from 1. Leave out to start at the top.' },
      to_line: { type: 'integer', description: 'The last line to read. Leave out to read to the end.' },
    },
    required: ['path'],
    title: (input) => `Reading ${named(input)}`,
    file: path,
    run: async (input, { project }) => {
      const file = await inside(project.folder, input.path);
      const [from, to] = [optionalLine(input, 'from_line'), optionalLine(input, 'to_line')];
      const info = await stat(file.path).catch(() => undefined);
      if (!info?.isFile()) throw new ToolError(`There is no file at ${file.name}. list_files shows what the project has.`);
      if (info.size > Math.max(READ_LIMIT, PICTURE_LIMIT) * 4) throw new ToolError(`${file.name} is ${info.size} bytes, which is too much to read.`);
      const data = await readFile(file.path);
      const size = pngSize(data);
      if (size) {
        if (data.length > PICTURE_LIMIT) throw new ToolError(`${file.name} is a picture of ${data.length} bytes, which is too much to show.`);
        return { text: `${file.name} is a PNG picture, ${size.width} by ${size.height} pixels.`, pictures: [data], result: `${size.width} × ${size.height}` };
      }
      if (!isText(data)) return { text: `${file.name} isn't text: it is ${data.length} bytes of something else.`, result: 'Not text' };
      const lines = data.toString('utf8').split('\n');
      if (from === undefined && to === undefined) {
        if (data.length <= READ_LIMIT) return { text: data.toString('utf8'), result: count(lines.length, 'line') };
        throw new ToolError(`${file.name} has ${lines.length} lines and ${data.length} bytes, which is too much at once. Read a part of it with from_line and to_line.`);
      }
      const first = from ?? 1;
      const last = Math.min(to ?? lines.length, lines.length);
      if (first > last) throw new ToolError(`${file.name} has ${lines.length} lines, so there is nothing from line ${first} to ${to ?? lines.length}.`);
      const part = lines.slice(first - 1, last).join('\n');
      if (Buffer.byteLength(part) > READ_LIMIT) throw new ToolError('That is too much at once. Read fewer lines.');
      return { text: `Lines ${first} to ${last} of ${lines.length}:\n${part}`, result: `Lines ${first} to ${last}` };
    },
  },

  write_file: {
    description: "Writes a whole text file of the project. It replaces the file if there is one, and makes the folders it is in. For a small change to a file that is there already, edit_file takes less.",
    properties: {
      path: { type: 'string', description: "The file's path from the project's folder, with forward slashes. Code goes under src/main/java, everything else under src/main/resources." },
      content: { type: 'string', description: 'Everything the file is to hold.' },
    },
    required: ['path', 'content'],
    title: (input) => `Writing ${named(input)}`,
    file: path,
    run: async (input, { project }) => {
      const file = await inside(project.folder, input.path);
      const content = text(input, 'content', 'everything the file is to hold');
      if (Buffer.byteLength(content) > WRITE_LIMIT) throw new ToolError(`That is more than a file here can hold, which is ${WRITE_LIMIT} bytes.`);
      if (file.name.toLowerCase().endsWith('.png')) throw new ToolError('A PNG is a picture, not text. draw_texture makes one.');
      if ((await stat(file.path).catch(() => undefined))?.isDirectory()) throw new ToolError(`${file.name} is a folder.`);
      await mkdir(dirname(file.path), { recursive: true });
      await writeFile(file.path, content);
      const lines = content.split('\n').length;
      return { text: `Wrote ${file.name}, ${count(lines, 'line')}.`, result: count(lines, 'line') };
    },
  },

  edit_file: {
    description: 'Changes one place in a text file of the project: old_text is taken out and new_text put there. old_text has to be in the file exactly once, with the same spaces and line breaks, so include enough of what is around the place to make it the only one.',
    properties: {
      path: { type: 'string', description: "The file's path from the project's folder, with forward slashes." },
      old_text: { type: 'string', description: 'What is there now, exactly as it is in the file.' },
      new_text: { type: 'string', description: 'What to put in its place. Empty takes old_text out.' },
    },
    required: ['path', 'old_text', 'new_text'],
    title: (input) => `Changing ${named(input)}`,
    file: path,
    run: async (input, { project }) => {
      const file = await inside(project.folder, input.path);
      const [old, next] = [text(input, 'old_text', 'what is in the file now'), text(input, 'new_text', 'what to put in its place')];
      if (!old) throw new ToolError('old_text is empty. It is the part of the file to replace.');
      const data = await readFile(file.path).catch(() => undefined);
      if (!data) throw new ToolError(`There is no file at ${file.name}. write_file makes one.`);
      if (!isText(data)) throw new ToolError(`${file.name} isn't text.`);
      const before = data.toString('utf8');
      const times = before.split(old).length - 1;
      if (times === 0) throw new ToolError(`old_text isn't in ${file.name}. It has to match exactly, spaces and line breaks too. Read the file again to see what it holds now.`);
      if (times > 1) throw new ToolError(`old_text is in ${file.name} ${times} times. Include more of what is around the place, so that it is there only once.`);
      const after = before.replace(old, () => next);
      if (Buffer.byteLength(after) > WRITE_LIMIT) throw new ToolError(`That would make the file bigger than a file here can be, which is ${WRITE_LIMIT} bytes.`);
      await writeFile(file.path, after);
      return { text: `Changed ${file.name}.`, result: 'Changed' };
    },
  },

  delete_file: {
    description: "Deletes a file of the project. Folders that are left empty go with it.",
    properties: { path: { type: 'string', description: "The file's path from the project's folder, with forward slashes." } },
    required: ['path'],
    title: (input) => `Deleting ${named(input)}`,
    file: path,
    run: async (input, { project }) => {
      const file = await inside(project.folder, input.path);
      const info = await stat(file.path).catch(() => undefined);
      if (!info) throw new ToolError(`There is no file at ${file.name}.`);
      if (!info.isFile()) throw new ToolError(`${file.name} is a folder. Delete the files in it one by one.`);
      await rm(file.path);
      for (let folder = dirname(file.path); folder !== project.folder && !(await readdir(folder).catch(() => ['?'])).length; folder = dirname(folder)) {
        await rm(folder, { recursive: true });
      }
      return { text: `Deleted ${file.name}.`, result: 'Deleted' };
    },
  },

  draw_texture: {
    description: "Draws a PNG texture pixel by pixel and saves it in the project, replacing the file if there is one. rows are the picture from top to bottom, each a line of characters, one for each pixel. palette says which color each character stands for. The texture comes back as a picture, enlarged, so look at it and draw it again if it isn't right. Item and block textures are 16 by 16 unless the mod needs another size.",
    properties: {
      path: { type: 'string', description: "Where the texture goes, from the project's folder, ending in .png. An item's texture goes to src/main/resources/assets/<mod id>/textures/item/<name>.png." },
      palette: { type: 'object', description: 'One entry for each character used in rows: the character, and its color as #rrggbb, or #rrggbbaa for one that is partly see-through. A dot is see-through without an entry.', additionalProperties: { type: 'string' } },
      rows: { type: 'array', description: 'The rows of pixels, from the top. All of them have the same length.', items: { type: 'string' } },
    },
    required: ['path', 'palette', 'rows'],
    title: (input) => `Drawing ${named(input)}`,
    file: path,
    run: async (input, { project }) => {
      const file = await inside(project.folder, input.path);
      if (!file.name.toLowerCase().endsWith('.png')) throw new ToolError('A texture is a PNG, so its path has to end in .png.');
      const { palette, rows } = input;
      if (typeof palette !== 'object' || palette === null || Array.isArray(palette)) throw new ToolError('palette is missing. It gives the color of each character, such as {"r": "#c0392b"}.');
      if (!Array.isArray(rows) || !rows.length || !rows.every((row) => typeof row === 'string')) throw new ToolError('rows is missing. It is the picture as lines of characters, one character for each pixel.');
      const colors = new Map<string, [number, number, number, number]>([['.', [0, 0, 0, 0]]]);
      for (const [key, value] of Object.entries(palette)) {
        const read = typeof value === 'string' ? (value.trim().toLowerCase() === 'transparent' ? [0, 0, 0, 0] as [number, number, number, number] : color(value)) : undefined;
        if ([...key].length !== 1) throw new ToolError(`"${key}" in the palette is more than one character. Each entry stands for one pixel.`);
        if (!read) throw new ToolError(`The color of "${key}" isn't one that can be read. Write colors as #rrggbb or #rrggbbaa.`);
        colors.set(key, read);
      }
      const pixels = (rows as string[]).map((row) => [...row]);
      const [width, height] = [pixels[0]!.length, pixels.length];
      const uneven = pixels.findIndex((row) => row.length !== width);
      if (uneven >= 0) throw new ToolError(`Row ${uneven + 1} has ${pixels[uneven]!.length} pixels, and the first row has ${width}. Every row has to have the same number.`);
      if (!width || width > TEXTURE_SIDE || height > TEXTURE_SIDE) throw new ToolError(`A texture here is from 1 to ${TEXTURE_SIDE} pixels on each side, and this is ${width} by ${height}.`);
      const rgba = new Uint8Array(width * height * 4);
      for (const [y, row] of pixels.entries()) {
        for (const [x, character] of row.entries()) {
          const pixel = colors.get(character);
          if (!pixel) throw new ToolError(`Row ${y + 1} uses "${character}", which the palette doesn't have.`);
          rgba.set(pixel, (y * width + x) * 4);
        }
      }
      const picture = { width, height, rgba };
      await mkdir(dirname(file.path), { recursive: true });
      await writeFile(file.path, encodePng(picture));
      // Shown at a size where single pixels can be told apart.
      const times = Math.max(1, Math.floor(256 / Math.max(width, height)));
      return {
        text: `Drew ${file.name}, ${width} by ${height} pixels. This is it${times > 1 ? `, ${times} times as large` : ''}:`,
        pictures: [encodePng(enlarge(picture, times))],
        result: `${width} × ${height}`,
      };
    },
  },

  preview_model: {
    description: "Draws a block or item model the way the game's inventory shows it, and answers with the picture: the model's boxes with their textures, seen from above and from one corner, with the north side on the right and the east side on the left. A flat item comes back as its layers. Use it after you write a model, to see that every side has the texture you meant and the boxes are where they should be. It draws the mod's own models and the game's, so you can look at one of the game's first. It shows no tints such as the green of grass, no animation, and nothing for what the game draws in code.",
    properties: { model: { type: 'string', description: 'The model as files name it, such as ruby:block/crusher for assets/ruby/models/block/crusher.json, or minecraft:block/furnace.' } },
    required: ['model'],
    title: (input) => `Looking at the model ${typeof input.model === 'string' ? input.model.trim().slice(0, 60) : ''}`.trim(),
    run: async (input, bench, signal) => {
      const model = text(input, 'model', 'the name of a model, such as ruby:block/crusher').trim().replace(/\.json$/, '');
      if (!/^([a-z0-9_.-]+:)?[a-z0-9_.\/-]+$/.test(model) || model.split(/[:/]/).includes('..')) throw new ToolError(`${model} isn't the name of a model. One is written as files write it, such as ruby:block/crusher.`);
      const read = async (path: string) => {
        // The mod's own files count before the game's, as they do in the game.
        for (const from of ['src/main/resources', 'src/client/resources']) {
          const file = await inside(bench.project.folder, `${from}/${path}`).catch(() => undefined);
          const data = file && (await readFile(file.path).catch(() => undefined));
          if (data) return data;
        }
        return (await bench.reference(signal)).read(path);
      };
      const preview = await previewModel(model, read);
      if (!preview) throw new ToolError(`There is no model ${model}: neither the mod nor what it is built against has assets/${model.includes(':') ? model.replace(':', '/models/') : `minecraft/models/${model}`}.json, or it isn't valid JSON.`);
      return {
        text: [`This is ${model}${preview.kind === 'flat' ? ', a flat item, as its layers one over the other' : ", as an inventory shows it: the top, the north side on the right and the east side on the left"}.`, ...preview.notes].join('\n'),
        pictures: [encodePng(preview.picture)],
        failed: preview.notes.length > 0 || undefined,
        result: preview.notes.length ? count(preview.notes.length, 'thing', 'things') + " it couldn't draw" : preview.kind === 'flat' ? 'A flat item' : 'Drawn',
      };
    },
  },

  search_game: {
    description: "Finds classes and data files in what this mod is built against: this exact version of the game, the mod loader, the game's libraries, and the other mods of the instance, Fabric API among them when it is installed. Use it before you rely on a class, a method or a file format from memory, because those change between Minecraft versions and yours may be of another one. It answers with paths for read_game.",
    properties: {
      query: { type: 'string', description: 'Words that all have to be in the path, in any case, such as "Item" for the class, "item properties" for a class inside it, or "recipe stick" for a data file.' },
    },
    required: ['query'],
    title: (input) => `Looking for ${typeof input.query === 'string' ? input.query.trim().slice(0, 60) : 'something'} in the game`,
    run: async (input, bench, signal) => {
      const query = text(input, 'query', 'what to look for').trim();
      if (!query) throw new ToolError('query is empty. It is what to look for.');
      const { paths, total } = await (await bench.reference(signal)).search(query);
      if (!total) return { text: `Nothing the mod is built against has all of "${query}" in its path. Try fewer or other words. A mod that isn't in the instance, such as Fabric API when it wasn't installed, can't be found or used.`, result: 'Nothing found' };
      return {
        text: [...paths, ...(total > paths.length ? [`… and ${total - paths.length} more. Add a word to narrow it down.`] : [])].join('\n'),
        result: `${total} found`,
      };
    },
  },

  read_game: {
    description: "Reads one thing the mod is built against, by a path from search_game or by a class's full name. A class comes back as its declaration: what it extends, and its public and protected fields, constructors and methods, without what is inside them. A JSON or other text file comes back as it is, which shows the format this version of the game expects. A PNG comes back as a picture.",
    properties: {
      path: { type: 'string', description: 'A path from search_game, such as net/minecraft/world/item/Item.class, or the full name of a class, such as net.minecraft.world.item.Item.' },
      find: { type: 'string', description: 'Only the fields and methods of a class, or the lines of a text file, that have this in them, in any case. Worth it for a class with hundreds of members.' },
    },
    required: ['path'],
    title: (input) => `Reading ${typeof input.path === 'string' ? gameName(input.path).slice(0, 60) : 'something'} from the game`,
    run: async (input, bench, signal) => {
      const typed = text(input, 'path', 'a path from search_game').trim();
      const find = optionalText(input, 'find');
      const found = await locate(await bench.reference(signal), typed);
      if (!found) throw new ToolError(`The mod isn't built against anything at ${typed}. search_game finds what there is.`);
      const [at, data] = found;
      if (at.endsWith('.class')) return { text: describeClass(data, { find }), result: 'A class' };
      const size = pngSize(data);
      if (size) {
        if (data.length > PICTURE_LIMIT) throw new ToolError(`${at} is a picture of ${data.length} bytes, which is too much to show.`);
        return { text: `${at} is a PNG picture, ${size.width} by ${size.height} pixels.`, pictures: [data], result: `${size.width} × ${size.height}` };
      }
      if (!isText(data)) return { text: `${at} isn't text: it is ${data.length} bytes of something else.`, result: 'Not text' };
      const lines = data.toString('utf8').split('\n');
      const wanted = find?.trim().toLowerCase();
      const shown = wanted ? lines.flatMap((line, i) => (line.toLowerCase().includes(wanted) ? [`${i + 1}: ${line}`] : [])) : lines;
      let body = shown.join('\n');
      if (wanted && !shown.length) body = `No line of ${at} has "${find!.trim()}" in it. It has ${count(lines.length, 'line')}.`;
      if (Buffer.byteLength(body) > READ_LIMIT) body = `${body.slice(0, READ_LIMIT)}\n… and more. Say what to find to see only those lines.`;
      return { text: body, result: count(lines.length, 'line') };
    },
  },

  read_game_code: {
    description: "Shows the Java code of a class the mod is built against, with what is inside its methods, which read_game leaves out. Use it to learn how the game itself does what you are about to write: how its furnace counts down, saves and tells its screen, how a chest opens its menu, how a sword does damage. It works for the game, the loader and the instance's other mods. The code is worked out from the compiled class, so comments are missing and a local name can differ from the original. Classes written inside the class are part of what comes back. Lines are numbered. A big class comes back as a list of where its methods start: read one with from_line and to_line.",
    properties: {
      path: { type: 'string', description: 'A class, by a path from search_game, such as net/minecraft/world/level/block/entity/AbstractFurnaceBlockEntity.class, or by its full name.' },
      find: { type: 'string', description: "Only the lines that have this in them, in any case, each with its number. The way to find where a method or a field is in a big class." },
      from_line: { type: 'integer', description: 'The first line to read, counted from 1.' },
      to_line: { type: 'integer', description: 'The last line to read.' },
    },
    required: ['path'],
    title: (input) => `Reading the code of ${typeof input.path === 'string' ? gameName(input.path).slice(0, 60) : 'something'} in the game`,
    run: async (input, bench, signal) => {
      const typed = text(input, 'path', 'a class, by a path from search_game or by its full name').trim();
      const find = optionalText(input, 'find')?.trim().toLowerCase();
      const [from, to] = [optionalLine(input, 'from_line'), optionalLine(input, 'to_line')];
      const found = await locate(await bench.reference(signal), typed);
      if (!found) throw new ToolError(`The mod isn't built against anything at ${typed}. search_game finds what there is.`);
      if (!found[0].endsWith('.class')) throw new ToolError(`${found[0]} isn't a class. read_game shows it as it is.`);
      const source = await bench.code(found[0], signal);
      if (!source) throw new ToolError(`The mod isn't built against anything at ${typed}. search_game finds what there is.`);
      const name = gameName(source.path);
      const lines = source.code.replace(/\n$/, '').split('\n');
      const numbered = (line: string, at: number) => `${at + 1}: ${line}`;
      if (find) {
        const hits = lines.flatMap((line, at) => (line.toLowerCase().includes(find) ? [numbered(line, at)] : []));
        if (!hits.length) return { text: `No line of ${name}'s code has "${find}" in it. It has ${count(lines.length, 'line')}.`, result: 'Nothing found' };
        const shown = hits.slice(0, 200);
        return { text: [...shown, ...(hits.length > shown.length ? [`… and ${hits.length - shown.length} more lines.`] : [])].join('\n'), result: count(hits.length, 'line') };
      }
      const first = from ?? 1;
      const last = Math.min(to ?? lines.length, lines.length);
      if (first > last) throw new ToolError(`${name}'s code has ${lines.length} lines, so there is nothing from line ${first} to ${to ?? lines.length}.`);
      const part = lines.slice(first - 1, last).map((line, at) => numbered(line, first - 1 + at)).join('\n');
      if (Buffer.byteLength(part) <= CODE_LIMIT) {
        const whole = first === 1 && last === lines.length;
        return { text: whole ? part : `Lines ${first} to ${last} of ${lines.length}:\n${part}`, result: whole ? count(lines.length, 'line') : `Lines ${first} to ${last}` };
      }
      if (from !== undefined || to !== undefined) throw new ToolError('That is too much at once. Read fewer lines.');
      // What starts a method, a constructor or a class inside: a line that ends by opening a block, no deeper than a class inside a class.
      const starts = lines.flatMap((line, at) => (/^ {3}( {3})?\S.*\{$/.test(line) && !/^\s*(static \{|\{)$/.test(line) ? [numbered(line.replace(/\s*\{$/, ''), at)] : []));
      const index = starts.slice(0, 400);
      return {
        text: [
          `${name}'s code has ${lines.length} lines, which is too much at once. This is where its methods and the classes inside it start. Read the ones you need with from_line and to_line.`,
          ...index,
          ...(starts.length > index.length ? [`… and ${starts.length - index.length} more. find shows where a name is.`] : []),
        ].join('\n'),
        result: `${lines.length} lines, shown as a list`,
      };
    },
  },

  build: {
    description: "Compiles the project's code against exactly what the instance runs and packs it with its other files into the mod, which goes into the instance. It takes seconds, and answers with what the compiler found: each mistake with its file and line. It also looks through the mod's other files and remarks on what a player would notice: an item or block without a model, a texture or a name, a block that drops nothing, a recipe or tag that names something that isn't there, JSON that can't be read. Build after you change code, and fix what it finds before you try the mod in the game.",
    properties: {},
    required: [],
    title: () => 'Building the mod',
    run: async (_input, bench, signal) => {
      const build = await bench.build(signal);
      return { text: buildText(build), failed: !build.ok, result: buildLine(build), build };
    },
  },

  test_in_game: {
    description: "Builds the mod, starts the game with it and waits until the game's log says whether the mod loaded or the game crashed. Then it closes the game again. It answers with how that went and with the lines of the log that say why. Starting the game takes a minute or more, so build first, and try in the game once it builds. Nobody plays during a try: it shows that the game starts with the mod, and what the mod writes to the log while it does.",
    properties: {},
    required: [],
    title: () => 'Trying the mod in the game',
    run: async (_input, bench, signal) => {
      const test = await bench.test(signal);
      if (!test.outcome) return { text: `${buildText(test.build)}\nSo the game wasn't started.`, failed: true, result: buildLine(test.build), build: test.build };
      const [line, told] = OUTCOMES[test.outcome];
      return {
        text: [`The try in the game ended as ${told}`, ...(test.log.length ? ["What the game's log says about it:", ...test.log.map(logText)] : [])].join('\n'),
        failed: test.outcome !== 'loaded',
        result: line,
        build: test.build,
        outcome: test.outcome,
      };
    },
  },

  test_in_world: {
    description: "Runs the mod's tests in a world. It builds the mod and the tests under src/test/java, starts a Minecraft server without a window, and has it run every test in an empty world of its own. It answers with how each test went, with what a failed one said, and with what the server's log says about the mod. This is how you show that something works and doesn't only load: that a machine turns its input into its output, that a block keeps what was put in it, that a recipe gives what it should. The player's worlds and screen are left alone, and it is quicker than a try in the game. It needs Fabric API in the instance. A test is a public method, not static, that returns nothing, takes one GameTestHelper and is marked @GameTest (net.fabricmc.fabric.api.gametest.v1.GameTest), in a class with a public constructor without arguments. Write no fabric.mod.json for the tests: Studio lists the classes itself. Each test gets an empty space of 8 by 8 by 8 blocks: put blocks and items there through the helper, let ticks pass, and say what has to be true. A test passes when it calls the helper's succeed, and fails when a check throws or its ticks run out, which is 20 unless maxTicks on the annotation says more. Read net.minecraft.gametest.framework.GameTestHelper with read_game before you write the first test, because its methods differ between versions. It also tells you which items and blocks the mod registered that have no model, name or loot table, even with no tests written yet.",
    properties: {},
    required: [],
    title: () => 'Testing the mod in a world',
    run: async (_input, bench, signal) => {
      const test = await bench.worldTest(signal);
      const remarks = test.problems.map((p) => `${p.file || 'the project'}${p.line ? `:${p.line}` : ''}: ${p.error ? 'error' : 'remark'}: ${p.text}`);
      if (!test.outcome) {
        if (!test.build.ok) return { text: `${buildText(test.build)}\nSo no server was started.`, failed: true, result: buildLine(test.build), build: test.build };
        return { text: ["The mod built, but its tests didn't, so no server was started.", ...remarks].join('\n'), failed: true, result: `${count(test.problems.filter((p) => p.error).length, 'mistake')} in the tests`, build: test.build };
      }
      const [line, told] = WORLDS[test.outcome];
      const failed = test.tests.filter((t) => !t.ok);
      const cases = test.tests.map((t) => `${t.ok ? 'passed' : t.required ? 'FAILED' : "failed, but needn't pass"}  ${t.name}${t.seconds === undefined ? '' : `  ${t.seconds} s`}${t.message ? `\n    ${t.message}` : ''}`);
      const { registered } = test;
      return {
        text: [
          `The tests in a world ended as ${told}`,
          ...(cases.length ? ['', ...cases] : []),
          ...(registered ? ['', `The mod registered ${count(registered.items.length, 'item')} and ${count(registered.blocks.length, 'block')}${registered.items.length + registered.blocks.length ? `: ${[...new Set([...registered.items, ...registered.blocks])].slice(0, 80).join(', ')}` : ''}.`] : []),
          ...(remarks.length ? ['', 'What it registered and has no files for:', ...remarks] : []),
          ...(test.log.length ? ['', "What the server's log says about it:", ...test.log.map(logText)] : []),
        ].join('\n'),
        failed: test.outcome !== 'passed',
        result: test.outcome === 'passed' || test.outcome === 'failed' ? `${test.tests.length - failed.length} of ${count(test.tests.length, 'test')} passed` : line,
        build: test.build,
      };
    },
  },
};

/** The tools as the model is told about them. Always the same and in the same order, so that Anthropic can keep them in its cache. */
export const TOOLS: Anthropic.Beta.BetaTool[] = (Object.entries(SPECS) as [StudioTool, Spec][]).map(([name, spec]) => ({
  name,
  description: spec.description,
  // Long inputs, such as a whole file, arrive piece by piece instead of all at once after a silence.
  eager_input_streaming: true,
  input_schema: { type: 'object', properties: spec.properties, required: spec.required },
}));

const isTool = (name: string): name is StudioTool => Object.hasOwn(SPECS, name);

/**
 * What a call is doing, in words for the person who follows along, before it is known how it went.
 * A call that is still arriving is described once the first thing it needs is there, which is what
 * every title is made from: the path or the query. Until then there is nothing to say about it.
 */
export function describeCall(name: string, input: unknown, whole = true): Pick<StudioStep, 'tool' | 'title' | 'file'> | undefined {
  if (!isTool(name)) return undefined;
  const given: Input = typeof input === 'object' && input !== null && !Array.isArray(input) ? (input as Input) : {};
  const spec = SPECS[name];
  const first = spec.required[0];
  if (!whole && first && typeof given[first] !== 'string') return undefined;
  return { tool: name, title: spec.title(given), file: spec.file?.(given) };
}

/** Carries out one call. Resolves either way: what went wrong is in the result, for the AI to act on. Only stopping throws. */
export async function runTool(name: string, input: unknown, bench: Workbench, signal: AbortSignal): Promise<ToolResult> {
  if (!isTool(name)) return { text: `There is no tool called ${name}. The tools are ${Object.keys(SPECS).join(', ')}.`, failed: true, result: 'No such tool' };
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { text: 'The input has to be an object with the fields the tool takes.', failed: true, result: "Couldn't read what it asked for" };
  const spec = SPECS[name];
  const missing = spec.required.find((key) => (input as Input)[key] === undefined || (input as Input)[key] === null);
  if (missing) return { text: `${missing} is missing: ${spec.properties[missing]!.description}`, failed: true, result: "Couldn't read what it asked for" };
  try {
    signal.throwIfAborted();
    return await spec.run(input as Input, bench, signal);
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    const message = error instanceof Error ? error.message : String(error);
    return { text: message, failed: true, result: message.split('\n')[0]!.slice(0, 200) };
  }
}
