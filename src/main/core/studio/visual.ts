import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  STUDIO_EDIT_SIDE, STUDIO_RECIPE_TYPES,
  type StudioChange, type StudioPicture, type StudioProject, type StudioRecipe, type StudioRecipeForm, type StudioRecipeType, type StudioTexture,
  type StudioThing, type StudioVisual,
} from '@shared/types';
import { thingIdFor } from '@shared/studio';
import { packageOf } from './fabric';
import { decodePng, encodePng, pngSize, type Picture } from './png';
import { inside } from './tools';

/**
 * What Studio's Visual view shows of a mod and how it changes it.
 *
 * Nothing is kept on the side: every look reads the project's files, so it shows what the AI wrote and
 * what was changed by hand just as well as what was made here. A change touches only the file it is
 * about, and only the part of it that the view understands. What it doesn't understand stays: other
 * fields of a JSON file are written back as they were, a file that can't be read isn't written at all,
 * and of the mod's code only one file is ever touched, between two lines that are marked for it.
 */

/** Where a mod's files other than code are. What every side runs comes first, and is where new files go. */
const ROOTS = ['src/main/resources', 'src/client/resources'];
const ID = /^([a-z0-9_.-]+):([a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*)$/;
/** What goes into a recipe: an item, or a tag with # in front. The game's own don't need "minecraft:". */
const INGREDIENT = /^#?(?:[a-z0-9_.-]+:)?[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*$/;
const TEXTURE_PATH = /^src\/(?:main|client)\/resources\/assets\/[a-z0-9_.-]+\/textures\/[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*\.png$/;
const JSON_LIMIT = 256 * 1024;
const SHOWN_PNG = 64 * 1024;
const TEXTURE_SIDE = 512;
const MOST = 500;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const pretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** The mod's files other than code: where each is in the project, by its path inside the mod. The first place that has one wins. */
async function resources(folder: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const root of ROOTS) {
    const entries = await readdir(join(folder, root), { withFileTypes: true, recursive: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const inner = join(entry.parentPath, entry.name).slice(join(folder, root).length + 1).split(/[\\/]/).join('/');
      if (!found.has(inner)) found.set(inner, `${root}/${inner}`);
    }
  }
  return found;
}

/** A JSON file of the project. Nothing when it isn't there, and what is wrong with it when it can't be read. */
async function json(folder: string, path: string | undefined): Promise<{ value?: unknown; bad?: string; text?: string } | undefined> {
  if (!path) return undefined;
  const data = await readFile(join(folder, path)).catch(() => undefined);
  if (!data) return undefined;
  if (data.length > JSON_LIMIT) return { bad: `${path} is too big to read.` };
  const text = data.toString('utf8');
  try {
    return { value: JSON.parse(text), text };
  } catch (error) {
    return { bad: `${path} isn't valid JSON: ${error instanceof Error ? error.message : String(error)}`, text };
  }
}

async function write(folder: string, path: string, data: string | Buffer): Promise<void> {
  const file = await inside(folder, path);
  await mkdir(dirname(file.path), { recursive: true });
  await writeFile(file.path, data);
}

async function remove(folder: string, path: string): Promise<void> {
  const file = await inside(folder, path);
  await rm(file.path, { force: true });
  for (let dir = dirname(file.path); dir !== folder && !(await readdir(dir).catch(() => ['?'])).length; dir = dirname(dir)) await rm(dir, { recursive: true });
}

// ----- The one file of code the Visual view writes -----

const CLASS = 'VisualContent';
const classPath = (project: Pick<StudioProject, 'modId'>) => `src/main/java/${packageOf(project).replaceAll('.', '/')}/${CLASS}.java`;
const START = /^\s*\/\/ Visual view: start\b/;
const END = /^\s*\/\/ Visual view: end\b/;
const LINE = /^\s*(item|block)\("([a-z0-9_.-]+)"\);\s*$/;

/** The class that registers what was added in the Visual view. It is written once, and after that only the marked lines change. */
const classText = (project: Pick<StudioProject, 'modId'>) => `package ${packageOf(project)};

import net.fabricmc.api.ModInitializer;
import net.minecraft.core.Registry;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.registries.Registries;
import net.minecraft.resources.Identifier;
import net.minecraft.resources.ResourceKey;
import net.minecraft.world.item.BlockItem;
import net.minecraft.world.item.Item;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.state.BlockBehaviour;

/**
 * The items and blocks that were added in the Visual view of XLauncher's Studio.
 *
 * Studio adds a line between the two marks for each of them, and takes the line out when the thing is
 * removed there. It changes nothing else in this file, so the rest is yours: to give an item more than
 * the plain kind has, take its line out from between the marks and register it your own way.
 */
public class ${CLASS} implements ModInitializer {
    private static final String MOD_ID = "${project.modId}";

    @Override
    public void onInitialize() {
        // Visual view: start. Studio keeps the lines from here to the end mark.
        // Visual view: end.
    }

    private static void item(String name) {
        ResourceKey<Item> key = ResourceKey.create(Registries.ITEM, Identifier.fromNamespaceAndPath(MOD_ID, name));
        Registry.register(BuiltInRegistries.ITEM, key, new Item(new Item.Properties().setId(key)));
    }

    private static void block(String name) {
        ResourceKey<Block> key = ResourceKey.create(Registries.BLOCK, Identifier.fromNamespaceAndPath(MOD_ID, name));
        Block block = Registry.register(BuiltInRegistries.BLOCK, key, new Block(BlockBehaviour.Properties.of().setId(key).strength(1.5F, 6.0F)));
        ResourceKey<Item> itemKey = ResourceKey.create(Registries.ITEM, Identifier.fromNamespaceAndPath(MOD_ID, name));
        Registry.register(BuiltInRegistries.ITEM, itemKey, new BlockItem(block, new Item.Properties().setId(itemKey).useBlockDescriptionPrefix()));
    }
}
`;

interface Marked {
  /** Missing when the file isn't there yet. */
  lines?: string[];
  start: number;
  end: number;
  made: { kind: 'item' | 'block'; name: string; at: number }[];
  /** Why the file can't be added to. */
  cannot?: string;
}

async function marked(project: StudioProject): Promise<Marked> {
  const path = classPath(project);
  const text = await readFile(join(project.folder, path), 'utf8').catch(() => undefined);
  if (text === undefined) return { start: -1, end: -1, made: [] };
  const lines = text.split('\n');
  const start = lines.findIndex((line) => START.test(line));
  const end = lines.findIndex((line, at) => at > start && END.test(line));
  if (start < 0 || end < 0) {
    return { lines, start: -1, end: -1, made: [], cannot: `${path} no longer has the two "Visual view" marks that say where new items and blocks go. Put them back, or ask the AI to add the item.` };
  }
  const made: Marked['made'] = [];
  for (let at = start + 1; at < end; at++) {
    const [, kind, name] = LINE.exec(lines[at]!) ?? [];
    if (kind && name) made.push({ kind: kind as 'item' | 'block', name, at });
  }
  return { lines, start, end, made };
}

// ----- Reading -----

/** Every text under a key of this name, anywhere in a JSON value, in the order they are written. */
function* texts(value: unknown, key: string, depth = 0): Generator<string> {
  if (depth > 12) return;
  if (Array.isArray(value)) for (const part of value) yield* texts(part, key, depth + 1);
  else if (isObject(value)) {
    for (const [name, part] of Object.entries(value)) {
      if (name === key && typeof part === 'string') yield part;
      else yield* texts(part, key, depth + 1);
    }
  }
}

/** A name as models write it, such as ruby_mod:item/ruby, in its two parts. The game's own go without the first. */
function split(ref: string): [namespace: string, path: string] | undefined {
  const [, namespace, path] = ID.exec(ref.includes(':') ? ref : `minecraft:${ref}`) ?? [];
  return namespace && path ? [namespace, path] : undefined;
}

const RECIPE_KINDS: Record<string, StudioRecipeType> = {
  crafting_shaped: 'shaped', crafting_shapeless: 'shapeless', smelting: 'smelting', blasting: 'blasting', smoking: 'smoking',
  campfire_cooking: 'campfire_cooking', stonecutting: 'stonecutting',
};
const kindOut = (type: StudioRecipeType) => `minecraft:${Object.entries(RECIPE_KINDS).find(([, short]) => short === type)![0]}`;
/** How long each way of cooking takes when the recipe doesn't say. */
export const COOKING_TICKS: Partial<Record<StudioRecipeType, number>> = { smelting: 200, blasting: 100, smoking: 100, campfire_cooking: 600 };

/** One thing that goes into a recipe, as newer versions write it ("minecraft:stick", "#minecraft:planks") or older ones ({"item": …}, {"tag": …}). */
function ingredientIn(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value
    : isObject(value) && Object.keys(value).length === 1 ? (typeof value.item === 'string' ? value.item : typeof value.tag === 'string' ? `#${value.tag}` : undefined)
      : undefined;
  return text !== undefined && INGREDIENT.test(text) ? text : undefined;
}
const usesObjects = (recipe: Json) => [recipe.ingredient, ...(Array.isArray(recipe.ingredients) ? recipe.ingredients : []), ...(isObject(recipe.key) ? Object.values(recipe.key) : [])].some(isObject);
const ingredientOut = (text: string, objects: boolean) => (!objects ? text : text.startsWith('#') ? { tag: text.slice(1) } : { item: text });

/**
 * A recipe as the Visual view shows it. Nothing, when the view would lose some of it: a kind it doesn't
 * know, or a place that takes one of several things.
 */
export function readRecipe(recipe: unknown): StudioRecipeForm | undefined {
  if (!isObject(recipe) || typeof recipe.type !== 'string') return undefined;
  const type = RECIPE_KINDS[recipe.type.replace(/^minecraft:/, '')];
  if (!type) return undefined;
  const { result } = recipe;
  const made = typeof result === 'string' ? result : isObject(result) ? (result.id ?? result.item) : undefined;
  const count = (isObject(result) ? result.count : undefined) ?? recipe.count ?? 1;
  if (typeof made !== 'string' || !INGREDIENT.test(made) || made.startsWith('#') || typeof count !== 'number' || !Number.isInteger(count) || count < 1) return undefined;
  const form = { type, result: made, count };
  if (type === 'shaped') {
    const { pattern, key } = recipe;
    if (!Array.isArray(pattern) || !pattern.length || pattern.length > 3 || !isObject(key)) return undefined;
    const cells = Array<string>(9).fill('');
    for (const [y, row] of pattern.entries()) {
      if (typeof row !== 'string' || row.length > 3) return undefined;
      for (const [x, letter] of [...row].entries()) {
        if (letter === ' ') continue;
        const item = ingredientIn(key[letter]);
        if (!item) return undefined;
        cells[y * 3 + x] = item;
      }
    }
    return { ...form, cells };
  }
  if (type === 'shapeless') {
    const { ingredients } = recipe;
    if (!Array.isArray(ingredients) || !ingredients.length || ingredients.length > 9) return undefined;
    const cells = ingredients.map(ingredientIn);
    return cells.every((cell) => cell !== undefined) ? { ...form, cells } : undefined;
  }
  const item = ingredientIn(recipe.ingredient);
  if (!item) return undefined;
  if (type === 'stonecutting') return { ...form, cells: [item] };
  const ticks = recipe.cookingtime ?? COOKING_TICKS[type];
  const xp = recipe.experience ?? 0;
  if (typeof ticks !== 'number' || typeof xp !== 'number') return undefined;
  return { ...form, cells: [item], ticks, xp };
}

/** Checks a recipe that came from outside, and gives it back with nothing in it but what belongs there. */
function checked(form: StudioRecipeForm): StudioRecipeForm {
  if (!isObject(form) || !STUDIO_RECIPE_TYPES.includes(form.type)) throw new Error("That isn't a kind of recipe the Visual view makes.");
  const { type, result, count } = form;
  if (!Array.isArray(form.cells) || form.cells.some((cell) => typeof cell !== 'string' || (cell !== '' && !INGREDIENT.test(cell)))) {
    throw new Error('What goes into a recipe is named by its id, such as minecraft:diamond, or by a tag with # in front.');
  }
  const cells = form.cells.map((cell) => cell.trim());
  if (typeof result !== 'string' || !INGREDIENT.test(result) || result.startsWith('#')) throw new Error('Say what the recipe makes, by its id, such as minecraft:diamond.');
  if (!Number.isInteger(count) || count < 1 || count > 99) throw new Error('A recipe makes from 1 to 99 at a time.');
  if (type === 'shaped') {
    if (cells.length !== 9 || cells.every((cell) => !cell)) throw new Error('Put at least one thing into the grid.');
    return { type, cells, result, count };
  }
  if (type === 'shapeless') {
    const used = cells.filter(Boolean);
    if (!used.length || used.length > 9) throw new Error('A recipe without a shape takes from one to nine things.');
    return { type, cells: used, result, count };
  }
  if (!cells[0]) throw new Error('Say what goes in.');
  if (type === 'stonecutting') return { type, cells: [cells[0]], result, count };
  const ticks = form.ticks ?? COOKING_TICKS[type]!;
  const xp = form.xp ?? 0;
  if (!Number.isInteger(ticks) || ticks < 1 || ticks > 32767) throw new Error('How long it cooks is from 1 to 32767 ticks.');
  if (typeof xp !== 'number' || !(xp >= 0 && xp <= 1000)) throw new Error('The experience is from 0 to 1000.');
  return { type, cells: [cells[0]], result, count, ticks, xp };
}

/** Which of a recipe's fields each kind has. A field of another kind goes when the kind changes. */
const FIELDS = ['pattern', 'key', 'ingredients', 'ingredient', 'cookingtime', 'experience'];

/**
 * The recipe's file for what the Visual view shows. It starts from what the file held, so whatever the
 * view doesn't show stays: its group, its category, what the result carries, and the older way of writing.
 */
export function writeRecipe(form: StudioRecipeForm, before?: unknown): Json {
  const was = isObject(before) ? before : {};
  const same = typeof was.type === 'string' && RECIPE_KINDS[was.type.replace(/^minecraft:/, '')] === form.type;
  const objects = usesObjects(was);
  const out: Json = { type: kindOut(form.type), ...was };
  if (!same) out.type = kindOut(form.type);
  const set: Json = {};
  if (form.type === 'shaped') {
    const used = form.cells.flatMap((cell, at) => (cell ? [at] : []));
    const [left, right] = [Math.min(...used.map((at) => at % 3)), Math.max(...used.map((at) => at % 3))];
    const [top, bottom] = [Math.floor(used[0]! / 3), Math.floor(used.at(-1)! / 3)];
    // An ingredient keeps the letter it had. A new one gets the first letter of its name, when that is free.
    const letters = new Map<string, string>();
    if (isObject(was.key)) for (const [letter, value] of Object.entries(was.key)) if (letter.length === 1 && letter !== ' ' && ingredientIn(value)) letters.set(ingredientIn(value)!, letter);
    const letterOf = (item: string) => {
      if (letters.has(item)) return letters.get(item)!;
      const taken = new Set(letters.values());
      const wanted = item.slice(Math.max(item.lastIndexOf(':'), item.lastIndexOf('/')) + 1).replace(/[^a-z]/g, '')[0]?.toUpperCase();
      const letter = [wanted, ...'#ABCDEFGHIJKLMNOPQRSTUVWXYZ'].find((l) => l && !taken.has(l))!;
      letters.set(item, letter);
      return letter;
    };
    set.pattern = Array.from({ length: bottom - top + 1 }, (_, y) => Array.from({ length: right - left + 1 }, (__, x) => {
      const item = form.cells[(top + y) * 3 + left + x]!;
      return item ? letterOf(item) : ' ';
    }).join(''));
    const inUse = new Set((set.pattern as string[]).join(''));
    set.key = Object.fromEntries([...letters].filter(([, letter]) => inUse.has(letter)).map(([item, letter]) => [letter, ingredientOut(item, objects)]));
  } else if (form.type === 'shapeless') {
    set.ingredients = form.cells.map((cell) => ingredientOut(cell, objects));
  } else {
    set.ingredient = ingredientOut(form.cells[0]!, objects);
    if (form.type !== 'stonecutting') {
      set.cookingtime = form.ticks;
      set.experience = form.xp;
    }
  }
  for (const field of FIELDS) {
    if (field in set) out[field] = set[field];
    else delete out[field];
  }
  // The result last, as the game's own recipes have it.
  const result = was.result;
  delete out.result;
  if (typeof result === 'string' && same) {
    out.result = form.result;
    if (form.count > 1 || 'count' in was) out.count = form.count;
  } else {
    const carried = isObject(result) ? result : {};
    const name = 'item' in carried && !('id' in carried) ? 'item' : 'id';
    out.result = { ...carried, [name]: form.result, ...(form.count > 1 || 'count' in carried || name === 'id' ? { count: form.count } : {}) };
    if (!same) delete out.count;
  }
  return out;
}

const RECIPE_FILE = /^data\/([a-z0-9_.-]+)\/recipes?\/(.+)\.json$/;

/** The words of a translation file for one thing: block.ruby_mod.ruby_block. */
const langKey = (kind: 'item' | 'block', namespace: string, path: string) => `${kind}.${namespace}.${path.replaceAll('/', '.')}`;
const langFile = (namespace: string) => `assets/${namespace}/lang/en_us.json`;

/** Everything the Visual view shows of a project, as its files have it right now. */
export async function read(project: StudioProject): Promise<StudioVisual> {
  const { folder } = project;
  const files = await resources(folder);
  const problems: string[] = [];
  const cache = new Map<string, Promise<unknown>>();
  /** What a JSON file of the mod holds, by its path inside the mod. Nothing, when it is missing or can't be read. */
  const load = (inner: string) => {
    let value = cache.get(inner);
    if (!value) {
      value = json(folder, files.get(inner)).then((file) => {
        if (file?.bad) problems.push(file.bad);
        return file?.value;
      });
      cache.set(inner, value);
    }
    return value;
  };

  const sources = await readdir(join(folder, 'src'), { withFileTypes: true, recursive: true }).catch(() => []);
  let code = '';
  for (const entry of sources) {
    if (!entry.isFile() || !entry.name.endsWith('.java') || code.length > 4 * 1024 ** 2) continue;
    code += await readFile(join(entry.parentPath, entry.name), 'utf8').catch(() => '');
  }
  const own = await marked(project);

  /** The texture a model shows, following the models it is built on for as long as they are the mod's own. */
  const textureOf = async (model: string): Promise<string | undefined> => {
    for (let ref: string | undefined = model, steps = 0; ref && steps < 5; steps++) {
      const at = split(ref);
      const value: unknown = at && (await load(`assets/${at[0]}/models/${at[1]}.json`));
      if (!isObject(value)) return undefined;
      const textures = isObject(value.textures) ? value.textures : {};
      const first = [textures.layer0, textures.all, ...Object.values(textures)].find((t) => typeof t === 'string' && !t.startsWith('#'));
      if (typeof first === 'string') return first;
      ref = typeof value.parent === 'string' ? value.parent : undefined;
    }
    return undefined;
  };

  const ids = new Map<string, 'item' | 'block'>();
  for (const inner of files.keys()) {
    const [, namespace, kind, name] = /^assets\/([a-z0-9_.-]+)\/(items|blockstates)\/(.+)\.json$/.exec(inner) ?? [];
    if (!namespace || !ID.test(`${namespace}:${name}`)) continue;
    const id = `${namespace}:${name}`;
    if (kind === 'blockstates' || !ids.has(id)) ids.set(id, kind === 'blockstates' ? 'block' : 'item');
  }
  // What was added here still counts when its files are gone, so that it can be taken out again.
  for (const { kind, name } of own.made) if (!ids.has(`${project.modId}:${name}`)) ids.set(`${project.modId}:${name}`, kind);

  const things: StudioThing[] = [];
  for (const [id, kind] of [...ids].sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, MOST)) {
    const [namespace, path] = split(id)!;
    const lang = await load(langFile(namespace));
    const words = isObject(lang) ? lang : {};
    const name = [words[langKey(kind, namespace, path)], words[langKey('item', namespace, path)]].find((word) => typeof word === 'string') as string | undefined;
    const item = await load(`assets/${namespace}/items/${path}.json`);
    const model = [...texts(item, 'model')][0] ?? (kind === 'block' ? [...texts(await load(`assets/${namespace}/blockstates/${path}.json`), 'model')][0] : undefined);
    const shown = model ? await textureOf(model) : undefined;
    const at = shown ? split(shown) : undefined;
    const inner = at && `assets/${at[0]}/textures/${at[1]}.png`;
    const short = path.slice(path.lastIndexOf('/') + 1);
    things.push({
      kind, id, name,
      texture: inner && files.get(inner),
      textureAt: inner && !files.has(inner) && at![0] !== 'minecraft' ? `${ROOTS[0]}/${inner}` : undefined,
      inCode: code.includes(`"${short}"`) || code.includes(`"${path}"`) || code.includes(`"${id}"`),
      visual: namespace === project.modId && own.made.some((made) => made.name === path),
    });
  }

  const recipes: StudioRecipe[] = [];
  for (const inner of [...files.keys()].sort()) {
    const [, namespace, name] = RECIPE_FILE.exec(inner) ?? [];
    if (!namespace || !ID.test(`${namespace}:${name}`) || recipes.length >= MOST) continue;
    const file = await json(folder, files.get(inner));
    if (file?.bad) problems.push(file.bad);
    const form = readRecipe(file?.value);
    recipes.push({
      id: `${namespace}:${name}`, path: files.get(inner)!, form,
      kind: isObject(file?.value) && typeof file.value.type === 'string' ? file.value.type : '',
      text: form ? undefined : file?.text?.slice(0, 20_000),
    });
  }

  const textures: StudioTexture[] = [];
  for (const [inner, path] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const [, namespace, name] = /^assets\/([a-z0-9_.-]+)\/textures\/(.+)\.png$/.exec(inner) ?? [];
    if (!namespace || !TEXTURE_PATH.test(path) || textures.length >= MOST) continue;
    const data = await readFile(join(folder, path)).catch(() => undefined);
    const size = data && pngSize(data);
    if (!size) {
      problems.push(`${path} isn't a PNG picture.`);
      continue;
    }
    textures.push({ path, id: `${namespace}:${name}`, ...size, png: data.length <= SHOWN_PNG ? data.toString('base64') : undefined });
  }

  return { things, recipes, textures, cannotAdd: own.cannot, problems: [...new Set(problems)] };
}

// ----- Textures -----

function texturePath(path: unknown): string {
  if (typeof path !== 'string' || !TEXTURE_PATH.test(path) || path.split('/').some((part) => part === '..' || part === '.')) {
    throw new Error("That isn't the path of one of the mod's textures.");
  }
  return path;
}

/** A texture's pixels, for the editor. */
export async function pixels(project: StudioProject, path: string): Promise<StudioPicture> {
  const file = await inside(project.folder, texturePath(path));
  const info = await stat(file.path).catch(() => undefined);
  if (!info?.isFile()) throw new Error(`There is no texture at ${path} any more.`);
  if (info.size > 4 * 1024 ** 2) throw new Error(`${path} is too big to edit here.`);
  const picture = decodePng(await readFile(file.path));
  if (!picture) throw new Error(`${path} is a kind of PNG that can't be edited here. It is left as it is.`);
  if (picture.width > STUDIO_EDIT_SIDE || picture.height > STUDIO_EDIT_SIDE) {
    throw new Error(`${path} is ${picture.width} by ${picture.height} pixels. The editor here takes textures up to ${STUDIO_EDIT_SIDE} on each side.`);
  }
  return { width: picture.width, height: picture.height, rgba: Buffer.from(picture.rgba).toString('base64') };
}

function pictureIn(picture: StudioPicture): Picture {
  const { width, height, rgba } = isObject(picture) ? (picture as unknown as StudioPicture) : ({} as StudioPicture);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > TEXTURE_SIDE || height > TEXTURE_SIDE || typeof rgba !== 'string') {
    throw new Error(`A texture is from 1 to ${TEXTURE_SIDE} pixels on each side.`);
  }
  const data = Buffer.from(rgba, 'base64');
  if (data.length !== width * height * 4) throw new Error('The picture has the wrong number of pixels.');
  return { width, height, rgba: new Uint8Array(data) };
}

/** What a new item or block looks like until it is drawn: a plain shape in greys, so it is easy to tell from a missing texture. */
function placeholder(kind: 'item' | 'block'): Picture {
  const side = 16;
  const rgba = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const edge = Math.min(x, y, side - 1 - x, side - 1 - y);
      const far = Math.abs(x - 7.5) + Math.abs(y - 7.5);
      let shade: number | undefined;
      if (kind === 'block') shade = edge === 0 ? 96 : (x * 7 + y * 13) % 5 === 0 ? 170 : 148;
      else if (far <= 6) shade = far > 5 ? 90 : x + y < 14 ? 190 : 150;
      if (shade !== undefined) rgba.set([shade, shade, shade + 8, 255], (y * side + x) * 4);
    }
  }
  return { width: side, height: side, rgba };
}

// ----- Changing -----

function thingId(id: unknown): [namespace: string, path: string] {
  const at = typeof id === 'string' ? ID.exec(id) : null;
  if (!at) throw new Error("That isn't the id of an item or a block.");
  return [at[1]!, at[2]!];
}

/** Changes one text in the mod's English translations, and leaves every other one as it is. */
async function setWords(project: StudioProject, files: Map<string, string>, namespace: string, change: (words: Json) => void): Promise<void> {
  const path = files.get(langFile(namespace)) ?? `${ROOTS[0]}/${langFile(namespace)}`;
  const file = await json(project.folder, path);
  if (file && (file.bad || !isObject(file.value))) throw new Error(file.bad ?? `${path} doesn't hold a list of translations. Put that right first, so that nothing in it gets lost.`);
  const words = (file?.value as Json | undefined) ?? {};
  change(words);
  await write(project.folder, path, pretty(words));
}

/** A JSON file that is only written when it isn't there yet: what is there already may have been made with care. */
async function start(project: StudioProject, files: Map<string, string>, inner: string, value: unknown): Promise<void> {
  if (!files.has(inner)) await write(project.folder, `${ROOTS[0]}/${inner}`, pretty(value));
}

async function add(project: StudioProject, kind: 'item' | 'block', typed: string): Promise<string> {
  if (kind !== 'item' && kind !== 'block') throw new Error('The Visual view adds items and blocks.');
  const name = typeof typed === 'string' ? typed.trim().slice(0, 60) : '';
  const path = thingIdFor(name);
  if (!name || !path) throw new Error('Give it a name with a letter or a digit in it.');
  const namespace = project.modId;
  const id = `${namespace}:${path}`;
  const files = await resources(project.folder);
  if (files.has(`assets/${namespace}/items/${path}.json`) || files.has(`assets/${namespace}/blockstates/${path}.json`)) throw new Error(`${project.name} has something with the id ${id} already. Give this one another name.`);

  // The code first: when that can't be done, nothing else is left behind.
  const own = await marked(project);
  if (own.cannot) throw new Error(own.cannot);
  if (own.made.some((made) => made.name === path)) throw new Error(`${project.name} has something with the id ${id} already. Give this one another name.`);
  const about = await json(project.folder, 'src/main/resources/fabric.mod.json');
  if (!about || about.bad || !isObject(about.value)) throw new Error(about?.bad ?? "The mod's fabric.mod.json is missing, so nothing can be added to the mod.");
  const lines = own.lines ?? classText(project).split('\n');
  const end = own.lines ? own.end : lines.findIndex((line) => END.test(line));
  lines.splice(end, 0, `        ${kind}("${path}");`);
  await write(project.folder, classPath(project), lines.join('\n'));
  // The game starts the class because the mod's own description lists it.
  const entry = `${packageOf(project)}.${CLASS}`;
  const points = isObject(about.value.entrypoints) ? about.value.entrypoints : {};
  const main = Array.isArray(points.main) ? points.main : points.main === undefined ? [] : [points.main];
  if (!main.some((point) => point === entry || (isObject(point) && point.value === entry))) {
    about.value.entrypoints = { ...points, main: [...main, entry] };
    await write(project.folder, 'src/main/resources/fabric.mod.json', pretty(about.value));
  }

  const texture = `assets/${namespace}/textures/${kind}/${path}.png`;
  if (!files.has(texture)) await write(project.folder, `${ROOTS[0]}/${texture}`, encodePng(placeholder(kind)));
  await start(project, files, `assets/${namespace}/items/${path}.json`, { model: { type: 'minecraft:model', model: `${namespace}:${kind}/${path}` } });
  if (kind === 'item') {
    await start(project, files, `assets/${namespace}/models/item/${path}.json`, { parent: 'minecraft:item/generated', textures: { layer0: `${namespace}:item/${path}` } });
  } else {
    await start(project, files, `assets/${namespace}/blockstates/${path}.json`, { variants: { '': { model: `${namespace}:block/${path}` } } });
    await start(project, files, `assets/${namespace}/models/block/${path}.json`, { parent: 'minecraft:block/cube_all', textures: { all: `${namespace}:block/${path}` } });
    // Without this the block drops nothing when it is broken.
    await start(project, files, `data/${namespace}/loot_table/blocks/${path}.json`, {
      type: 'minecraft:block',
      pools: [{ rolls: 1, entries: [{ type: 'minecraft:item', name: id }], conditions: [{ condition: 'minecraft:survives_explosion' }] }],
    });
  }
  await setWords(project, files, namespace, (words) => (words[langKey(kind, namespace, path)] = name));
  return id;
}

async function removeThing(project: StudioProject, id: string): Promise<void> {
  const [namespace, path] = thingId(id);
  const own = await marked(project);
  const lines = own.made.filter((made) => namespace === project.modId && made.name === path);
  if (!lines.length || !own.lines) throw new Error(`${id} wasn't added in the Visual view, so the mod's own code makes it. Ask the AI to take it out, or change the code yourself.`);
  const files = await resources(project.folder);
  const gone = new Set(lines.map((line) => line.at));
  await write(project.folder, classPath(project), own.lines.filter((_, at) => !gone.has(at)).join('\n'));
  for (const inner of [
    `assets/${namespace}/items/${path}.json`, `assets/${namespace}/models/item/${path}.json`, `assets/${namespace}/models/block/${path}.json`,
    `assets/${namespace}/blockstates/${path}.json`, `assets/${namespace}/textures/item/${path}.png`, `assets/${namespace}/textures/block/${path}.png`,
    `data/${namespace}/loot_table/blocks/${path}.json`,
  ]) {
    for (const root of ROOTS) if (files.get(inner) === `${root}/${inner}`) await remove(project.folder, `${root}/${inner}`);
  }
  if (files.has(langFile(namespace))) {
    await setWords(project, files, namespace, (words) => {
      delete words[langKey('item', namespace, path)];
      delete words[langKey('block', namespace, path)];
    }).catch(() => undefined);
  }
}

/** What a change that takes something out is about, for asking first. Nothing, for the changes that need no asking. */
export function removes(change: StudioChange): string | undefined {
  return isObject(change) && (change.type === 'remove' || change.type === 'removeRecipe') && typeof change.id === 'string' ? change.id : undefined;
}

/** Makes one change to the project's files. Resolves to the id of what was added, when something was. */
export async function change(project: StudioProject, change: StudioChange): Promise<string | undefined> {
  if (!isObject(change)) throw new Error("That isn't a change the Visual view makes.");
  const { folder } = project;
  switch (change.type) {
    case 'name': {
      const [namespace, path] = thingId(change.id);
      const name = typeof change.name === 'string' ? change.name.trim().slice(0, 100) : '';
      if (!name) throw new Error('Give it a name.');
      const files = await resources(folder);
      const kind = files.has(`assets/${namespace}/blockstates/${path}.json`) ? 'block' : 'item';
      await setWords(project, files, namespace, (words) => {
        // A block's item can have a name of its own. Where it has, that is the one the player reads in the inventory, so both change.
        if (kind === 'block' && langKey('item', namespace, path) in words) words[langKey('item', namespace, path)] = name;
        words[langKey(kind, namespace, path)] = name;
      });
      return undefined;
    }
    case 'texture': {
      const path = texturePath(change.path);
      const picture = pictureIn(change.picture);
      if ((await stat(join(folder, path)).catch(() => undefined))?.isDirectory()) throw new Error(`${path} is a folder.`);
      await write(folder, path, encodePng(picture));
      return undefined;
    }
    case 'recipe': {
      const [namespace, name] = thingId(change.id);
      const form = checked(change.form);
      const files = await resources(folder);
      const path = files.get(`data/${namespace}/recipe/${name}.json`) ?? files.get(`data/${namespace}/recipes/${name}.json`) ?? `${ROOTS[0]}/data/${namespace}/recipe/${name}.json`;
      const file = await json(folder, path);
      if (file?.bad) throw new Error(`${file.bad} Put that right first, so that nothing in it gets lost.`);
      if (file && !readRecipe(file.value)) throw new Error(`${path} holds a recipe the Visual view can't show, so it can't change it either.`);
      await write(folder, path, pretty(writeRecipe(form, file?.value)));
      return file ? undefined : `${namespace}:${name}`;
    }
    case 'removeRecipe': {
      const [namespace, name] = thingId(change.id);
      const files = await resources(folder);
      const paths = [`data/${namespace}/recipe/${name}.json`, `data/${namespace}/recipes/${name}.json`].flatMap((inner) => ROOTS.map((root) => `${root}/${inner}`)).filter((path) => [...files.values()].includes(path));
      if (!paths.length) throw new Error(`There is no recipe ${change.id} any more.`);
      for (const path of paths) await remove(folder, path);
      return undefined;
    }
    case 'add': return add(project, change.kind, change.name);
    case 'remove': return void (await removeThing(project, change.id));
    default: throw new Error("That isn't a change the Visual view makes.");
  }
}
