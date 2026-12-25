import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { StudioProblem } from '@shared/types';
import { filesIn, RESOURCES, SOURCES } from './fabric';
import { pngSize } from './png';
import type { Reference } from './reference';

/**
 * Looks through a mod's files for what the compiler can't see and the game only shows to a player
 * who looks: an item without a model or a name, a model that points at a texture that isn't there,
 * a block that drops nothing, a recipe that names an item nobody has.
 *
 * It reads the project's files and the game's own, and starts nothing. It only knows the things of
 * a mod that have a file: something the code registers without any file to its name isn't seen.
 * Where the game's files aren't laid out the way a check expects, that check is left out, because
 * then the layout this was written for isn't the one this version of the game reads.
 */

/** At most this many remarks. The first ones are the ones to fix first. */
const LIMIT = 40;

/** One of each kind of file from the game. A check that depends on a layout looks for its file first. */
const KNOWN = {
  items: 'assets/minecraft/items/stick.json',
  models: 'assets/minecraft/models/item/generated.json',
  textures: 'assets/minecraft/textures/item/stick.png',
  blocks: 'assets/minecraft/blockstates/stone.json',
  loot: 'data/minecraft/loot_table/blocks/stone.json',
  recipes: 'data/minecraft/recipe/stick.json',
  itemTags: 'data/minecraft/tags/item/planks.json',
  blockTags: 'data/minecraft/tags/block/planks.json',
};

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const isObject = (value: Json | undefined): value is { [key: string]: Json } => typeof value === 'object' && value !== null && !Array.isArray(value);

/** "ruby:item/gem" as its two parts. A name without a namespace is the game's own. */
function id(text: string): [namespace: string, path: string] | undefined {
  const [, namespace, path] = /^(?:([a-z0-9_.-]+):)?([a-z0-9_.\/-]+)$/.exec(text) ?? [];
  return path ? [namespace ?? 'minecraft', path] : undefined;
}

/** Every text in a file that is the value of one of these keys, however deep. */
function valuesOf(json: Json, keys: Set<string>, found: string[] = []): string[] {
  if (Array.isArray(json)) for (const part of json) valuesOf(part, keys, found);
  else if (isObject(json)) {
    for (const [key, value] of Object.entries(json)) {
      if (keys.has(key) && typeof value === 'string') found.push(value);
      else valuesOf(value, keys, found);
    }
  }
  return found;
}

/** The items a loot table gives by name. Its other entries name tags and other tables. */
function itemsGiven(json: Json, found: string[] = []): string[] {
  if (Array.isArray(json)) for (const part of json) itemsGiven(part, found);
  else if (isObject(json)) {
    if ((json.type === 'minecraft:item' || json.type === 'item') && typeof json.name === 'string') found.push(json.name);
    for (const value of Object.values(json)) itemsGiven(value, found);
  }
  return found;
}

/** What a recipe's keys say that isn't an item: its kind, where it is listed, and what only it understands. */
const NOT_ITEMS = new Set(['type', 'category', 'group', 'pattern', 'show_notification', 'experience', 'cookingtime', 'count', 'components']);

/** Every item and item tag a recipe names: in what it takes and in what it makes. */
function namedIn(json: Json, found = new Set<string>(), key = ''): Set<string> {
  if (typeof json === 'string') {
    if (/^#?[a-z0-9_.-]+:[a-z0-9_.\/-]+$/.test(json)) found.add(json);
  } else if (Array.isArray(json)) for (const part of json) namedIn(part, found, key);
  else if (isObject(json)) {
    for (const [name, value] of Object.entries(json)) {
      // The letters of a shaped recipe's key are names of their own.
      if (key === 'key' || !NOT_ITEMS.has(name)) namedIn(value, found, name);
    }
  }
  return found;
}

export interface CheckInput {
  /** The project's folder. */
  dir: string;
  modId: string;
  /** What the mod is built against: the game's own files, and those of the instance's other mods. */
  reference: Reference;
}

/** What is wrong with a mod's files, as remarks: none of it keeps the mod from building. */
export async function checkFiles({ dir, modId, reference }: CheckInput): Promise<StudioProblem[]> {
  const remarks: StudioProblem[] = [];
  const remark = (file: string, text: string) => void remarks.push({ file, line: 0, error: false, text });

  // As the mod will hold them: by their names inside the jar, with where each is in the project.
  const files = new Map<string, string>();
  for (const from of RESOURCES) for (const name of await filesIn(join(dir, from))) files.set(name, `${from}/${name}`);
  const sources = new Set<string>();
  for (const from of SOURCES) for (const name of await filesIn(join(dir, from))) sources.add(name);

  const known = Object.fromEntries(await Promise.all(Object.entries(KNOWN).map(async ([kind, path]) => [kind, await reference.has(path)]))) as Record<keyof typeof KNOWN, boolean>;
  const there = async (path: string) => files.has(path) || (await reference.has(path));

  const parsed = new Map<string, Json>();
  for (const [name, at] of files) {
    if (name.endsWith('.png')) {
      if (!pngSize(await readFile(join(dir, at)))) remark(at, "This isn't a PNG picture, though its name says so. The game shows the missing texture in its place.");
      continue;
    }
    if (!name.endsWith('.json') && !name.endsWith('.mcmeta')) continue;
    try {
      parsed.set(name, JSON.parse((await readFile(join(dir, at), 'utf8')).replace(/^\uFEFF/, '')) as Json);
    } catch (error) {
      remark(at, `This isn't valid JSON, so the game leaves the file out: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const at = (name: string) => files.get(name)!;
  /** The files of one kind that are the mod's own, by the name each gives its thing: "gem" for items/gem.json. */
  const own = (folder: string) => new Map([...parsed].flatMap(([name, json]) => (name.startsWith(folder) && name.endsWith('.json') ? [[name.slice(folder.length, -5), json] as const] : [])));

  const lang = parsed.get(`assets/${modId}/lang/en_us.json`);
  const names = isObject(lang) ? lang : {};
  const langFile = `src/main/resources/assets/${modId}/lang/en_us.json`;
  const items = own(`assets/${modId}/items/`);
  const blocks = own(`assets/${modId}/blockstates/`);

  // The mod's own description.
  const about = parsed.get('fabric.mod.json');
  if (isObject(about)) {
    const entrypoints = isObject(about.entrypoints) ? Object.values(about.entrypoints).flatMap((list) => (Array.isArray(list) ? list : [])) : [];
    for (const entry of entrypoints) {
      const named = typeof entry === 'string' ? entry : isObject(entry) && typeof entry.value === 'string' ? entry.value : undefined;
      // "a.b.Mod::start" names a method of Mod, and a class inside another is written in the outer one's file.
      const file = named && `${named.split('::')[0]!.split('$')[0]!.replaceAll('.', '/')}.java`;
      if (file && !sources.has(file)) remark(at('fabric.mod.json'), `The entry point ${named} has no code: there is no ${file} under src/main/java or src/client/java. The game crashes when it starts a mod whose entry point is missing.`);
    }
    for (const mixin of Array.isArray(about.mixins) ? about.mixins : []) {
      const config = typeof mixin === 'string' ? mixin : isObject(mixin) && typeof mixin.config === 'string' ? mixin.config : undefined;
      if (config && !files.has(config)) remark(at('fabric.mod.json'), `"mixins" lists ${config}, which isn't among the mod's resources. The game crashes when it can't find it.`);
      // Nothing checks a mixin while building, so at least what its config names has to be there.
      const mixins = config ? parsed.get(config) : undefined;
      if (!config || !isObject(mixins)) continue;
      const home = typeof mixins.package === 'string' ? mixins.package : undefined;
      if (!home) remark(at(config), 'It has no "package", which says where its mixin classes are. The game crashes without it.');
      if (typeof mixins.refmap === 'string') remark(at(config), '"refmap" names a file that only Gradle makes, and Studio builds without Gradle. Take the line out: since 26.1 the game\'s names are its real ones, and nothing has to be mapped.');
      for (const [list, side] of [['mixins', ''], ['client', 'src/client/java'], ['server', '']] as const) {
        for (const name of Array.isArray(mixins[list]) ? (mixins[list] as Json[]) : []) {
          if (typeof name !== 'string' || !home) continue;
          const file = `${`${home}.${name}`.split('$')[0]!.replaceAll('.', '/')}.java`;
          if (!sources.has(file)) remark(at(config), `"${list}" lists ${name}, and there is no ${file} under ${side || 'src/main/java'}. The game crashes when a mixin it was told about is missing.`);
        }
      }
    }
    if (typeof about.accessWidener === 'string' && !files.has(about.accessWidener)) remark(at('fabric.mod.json'), `"accessWidener" is ${about.accessWidener}, which isn't among the mod's resources. The game crashes when it can't find it.`);
    if (typeof about.icon === 'string' && !files.has(about.icon)) remark(at('fabric.mod.json'), `"icon" is ${about.icon}, which isn't among the mod's resources.`);
  }

  // Items: each has a definition that names a model, and a name.
  if (known.items) {
    for (const [name, json] of items) {
      const file = at(`assets/${modId}/items/${name}.json`);
      const models = valuesOf(json, new Set(['model']));
      if (!models.length) remark(file, 'This item definition names no model, so the item shows as the missing texture. The game\'s own, such as assets/minecraft/items/stick.json, show what one holds.');
      if (known.models) {
        for (const model of models) {
          const [namespace, path] = id(model) ?? [];
          if (namespace && !(await there(`assets/${namespace}/models/${path}.json`))) remark(file, `It names the model ${model}, and there is no assets/${namespace}/models/${path}.json.`);
        }
      }
      // The item of a block goes by the block's name.
      const key = blocks.has(name) ? `block.${modId}.${name}` : `item.${modId}.${name}`;
      if (![`item.${modId}.${name}`, `block.${modId}.${name}`].some((either) => typeof names[either] === 'string')) remark(langFile, `"${key}" is missing, so the player sees that key instead of the item's name.`);
    }
    for (const key of Object.keys(names)) {
      const [, name] = new RegExp(`^item\\.${modId}\\.([a-z0-9_]+)$`).exec(key) ?? [];
      if (name && !items.has(name)) remark(langFile, `It names an item ${name}, which has no definition at assets/${modId}/items/${name}.json. Without one the item shows as the missing texture.`);
    }
  }

  // Blocks: each has its states with models, a name, and something it drops.
  if (known.blocks) {
    for (const [name, json] of blocks) {
      const file = at(`assets/${modId}/blockstates/${name}.json`);
      const models = valuesOf(json, new Set(['model']));
      if (!models.length) remark(file, 'These block states name no model, so the block shows as the missing texture.');
      if (known.models) {
        for (const model of new Set(models)) {
          const [namespace, path] = id(model) ?? [];
          if (namespace && !(await there(`assets/${namespace}/models/${path}.json`))) remark(file, `It names the model ${model}, and there is no assets/${namespace}/models/${path}.json.`);
        }
      }
      if (typeof names[`block.${modId}.${name}`] !== 'string') remark(langFile, `"block.${modId}.${name}" is missing, so the player sees that key instead of the block's name.`);
      if (known.loot && !files.has(`data/${modId}/loot_table/blocks/${name}.json`)) {
        remark(file, `The block ${name} has no loot table at data/${modId}/loot_table/blocks/${name}.json, so it drops nothing when it is broken. Leave it like that only if that is meant.`);
      }
      if (known.items && !items.has(name)) remark(file, `The block ${name} has no item definition at assets/${modId}/items/${name}.json. If it has an item to place it with, that item shows as the missing texture.`);
    }
    for (const key of Object.keys(names)) {
      const [, name] = new RegExp(`^block\\.${modId}\\.([a-z0-9_]+)$`).exec(key) ?? [];
      if (name && !blocks.has(name)) remark(langFile, `It names a block ${name}, which has no block states at assets/${modId}/blockstates/${name}.json. Without them the block shows as the missing texture.`);
    }
  }

  // Models: what each is built on and the textures it uses are there.
  if (known.models) {
    for (const [name, json] of own(`assets/${modId}/models/`)) {
      if (!isObject(json)) continue;
      const file = at(`assets/${modId}/models/${name}.json`);
      const [namespace, path] = typeof json.parent === 'string' ? id(json.parent) ?? [] : [];
      // Some parents are built into the game and have no file.
      if (namespace && !path!.startsWith('builtin/') && !(await there(`assets/${namespace}/models/${path}.json`))) remark(file, `Its parent is ${json.parent as string}, and there is no assets/${namespace}/models/${path}.json.`);
      if (!known.textures || !isObject(json.textures)) continue;
      for (const [slot, texture] of Object.entries(json.textures)) {
        // "#side" stands for another of the model's own textures.
        if (typeof texture !== 'string' || texture.startsWith('#')) continue;
        const [space, picture] = id(texture) ?? [];
        if (space && !(await there(`assets/${space}/textures/${picture}.png`))) remark(file, `Its texture "${slot}" is ${texture}, and there is no assets/${space}/textures/${picture}.png. The game shows the missing texture in its place.`);
      }
    }
  }

  const itemThere = (namespace: string, path: string) => there(`assets/${namespace}/items/${path}.json`);
  const blockThere = (namespace: string, path: string) => there(`assets/${namespace}/blockstates/${path}.json`);
  /** Why a name of an item or of a tag of items can't be right, or nothing when it can. */
  const wrongItem = async (named: string): Promise<string | undefined> => {
    const tag = named.startsWith('#');
    const [namespace, path] = id(tag ? named.slice(1) : named) ?? [];
    if (!namespace) return undefined;
    if (tag) return known.itemTags && !(await there(`data/${namespace}/tags/item/${path}.json`)) ? `the tag ${named}, and neither the mod nor anything in the instance has data/${namespace}/tags/item/${path}.json` : undefined;
    if (!known.items || (await itemThere(namespace, path!))) return undefined;
    return namespace === modId ? `the item ${named}, which has no definition at assets/${modId}/items/${path}.json` : `the item ${named}, which neither the game nor a mod of the instance has`;
  };

  // Recipes: what they take and make exists, and a shaped one explains every letter it uses.
  if (known.recipes) {
    for (const [name, json] of own(`data/${modId}/recipe/`)) {
      const file = at(`data/${modId}/recipe/${name}.json`);
      if (!isObject(json)) continue;
      if (typeof json.type !== 'string') remark(file, 'This recipe has no "type", so the game leaves it out.');
      // A recipe of a kind another mod brings may name other things than items.
      for (const named of typeof json.type === 'string' && id(json.type)?.[0] === 'minecraft' ? namedIn(json) : []) {
        const wrong = await wrongItem(named);
        if (wrong) remark(file, `It names ${wrong}. The game leaves a recipe out when it can't read it.`);
      }
      if (Array.isArray(json.pattern) && isObject(json.key)) {
        const used = new Set(json.pattern.flatMap((row) => (typeof row === 'string' ? [...row] : [])).filter((letter) => letter !== ' '));
        for (const letter of used) if (!(letter in json.key)) remark(file, `Its pattern uses "${letter}", which "key" doesn't explain.`);
        for (const letter of Object.keys(json.key)) if (!used.has(letter)) remark(file, `"key" explains "${letter}", which the pattern doesn't use. The game refuses such a recipe.`);
      }
    }
  }

  // Loot tables: the items they give exist.
  if (known.loot) {
    for (const [name, json] of own(`data/${modId}/loot_table/`)) {
      for (const named of new Set(itemsGiven(json))) {
        const wrong = await wrongItem(named);
        if (wrong) remark(at(`data/${modId}/loot_table/${name}.json`), `It gives ${wrong}.`);
      }
    }
  }

  // Tags, the mod's own and the ones of others it adds to: what they list exists.
  for (const [kind, folder, isThere] of [['item', 'tags/item/', itemThere], ['block', 'tags/block/', blockThere]] as const) {
    if (!(kind === 'item' ? known.itemTags && known.items : known.blockTags && known.blocks)) continue;
    for (const [name, json] of parsed) {
      const [, space, tag] = new RegExp(`^data/([^/]+)/${folder}(.+)\\.json$`).exec(name) ?? [];
      if (!space || !isObject(json) || !Array.isArray(json.values)) continue;
      for (const value of json.values) {
        // One that is marked as not needed may be missing.
        const named = typeof value === 'string' ? value : undefined;
        const [namespace, path] = named ? id(named.replace(/^#/, '')) ?? [] : [];
        if (!named || !namespace) continue;
        const found = named.startsWith('#') ? await there(`data/${namespace}/${folder}${path}.json`) : await isThere(namespace, path!);
        if (!found) remark(at(name), `The tag ${space}:${tag} lists ${named}, and there is no such ${named.startsWith('#') ? 'tag' : kind}. One wrong entry makes the game drop the whole tag.`);
      }
    }
  }

  const seen = new Set<string>();
  const once = remarks.filter((r) => !seen.has(`${r.file}\n${r.text}`) && seen.add(`${r.file}\n${r.text}`));
  if (once.length <= LIMIT) return once;
  return [...once.slice(0, LIMIT), { file: '', line: 0, error: false, text: `… and ${once.length - LIMIT} more remarks about the mod's files.` }];
}

/**
 * Holds what a mod registered with the game, as a server said it, against the mod's files. This
 * finds what looking at the files alone can't: an item the code registers that has no file at all.
 * What checkFiles says already, because one of the item's files is there, isn't said again.
 */
export async function checkRegistered({ dir, modId, reference }: CheckInput, registered: { items: string[]; blocks: string[] }): Promise<StudioProblem[]> {
  const files = new Set<string>();
  for (const from of RESOURCES) for (const name of await filesIn(join(dir, from))) files.add(name);
  const langFile = `src/main/resources/assets/${modId}/lang/en_us.json`;
  const names = await readFile(join(dir, langFile), 'utf8').then((text) => JSON.parse(text) as Json, () => undefined);
  const named = (key: string) => isObject(names) && typeof names[key] === 'string';
  const own = (ids: string[]) => ids.flatMap((full) => (full.startsWith(`${modId}:`) ? [full.slice(modId.length + 1)] : []));
  const [items, blocks, loot] = await Promise.all([KNOWN.items, KNOWN.blocks, KNOWN.loot].map((path) => reference.has(path)));
  const remarks: StudioProblem[] = [];
  const remark = (file: string, text: string) => void remarks.push({ file, line: 0, error: false, text });
  const blockNames = new Set(own(registered.blocks));

  for (const name of own(registered.items)) {
    const defined = files.has(`assets/${modId}/items/${name}.json`);
    const hasName = named(`item.${modId}.${name}`) || named(`block.${modId}.${name}`);
    if (items && !defined && !named(`item.${modId}.${name}`)) remark('', `The mod registers the item ${modId}:${name}, which has no definition at assets/${modId}/items/${name}.json. Without one it shows as the missing texture.`);
    if (!hasName && !defined) remark(langFile, `"${blockNames.has(name) ? 'block' : 'item'}.${modId}.${name}" is missing, so the player sees that key instead of the name of the item the mod registers.`);
  }
  for (const name of blockNames) {
    const stated = files.has(`assets/${modId}/blockstates/${name}.json`);
    if (stated) continue;
    if (blocks && !named(`block.${modId}.${name}`)) remark('', `The mod registers the block ${modId}:${name}, which has no block states at assets/${modId}/blockstates/${name}.json. Without them it shows as the missing texture.`);
    if (!named(`block.${modId}.${name}`) && !own(registered.items).includes(name)) remark(langFile, `"block.${modId}.${name}" is missing, so the player sees that key instead of the name of the block the mod registers.`);
    if (loot && !files.has(`data/${modId}/loot_table/blocks/${name}.json`)) remark('', `The block ${modId}:${name} has no loot table at data/${modId}/loot_table/blocks/${name}.json, so it drops nothing when it is broken. Leave it like that only if that is meant.`);
  }
  return remarks.slice(0, LIMIT);
}
