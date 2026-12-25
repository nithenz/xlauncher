import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scaffold } from '../src/main/core/studio/fabric';
import { decodePng, encodePng } from '../src/main/core/studio/png';
import { change, pixels, read, readRecipe, writeRecipe } from '../src/main/core/studio/visual';
import type { StudioProject, StudioRecipeForm } from '../src/shared/types';

let project: StudioProject;
const RES = 'src/main/resources';
const at = (path: string) => join(project.folder, path);
const put = async (path: string, text: string | Buffer) => {
  await mkdir(dirname(at(path)), { recursive: true });
  await writeFile(at(path), text);
};
const get = (path: string) => readFile(at(path), 'utf8');
const getJson = async (path: string) => JSON.parse(await get(path)) as Record<string, unknown>;
const exists = (path: string) => readFile(at(path)).then(() => true, () => false);

beforeEach(async () => {
  const folder = await mkdtemp(join(tmpdir(), 'xl visual-'));
  project = { id: 'ruby-mod-abc', name: 'Ruby Mod', kind: 'mod', modId: 'ruby_mod', instanceId: 'i', created: 1, folder };
  for (const file of scaffold(project)) await put(file.path, file.text);
});
afterEach(() => rm(project.folder, { recursive: true, force: true }));

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
};
/** A PNG as other programs write them: here with a palette of two bits a pixel, and filtered rows. */
function palettePng(): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(4, 0);
  header.writeUInt32BE(2, 4);
  header.set([2, 3, 0, 0, 0], 8);
  // Row one: 0 1 2 3, unfiltered. Row two: the same, written as "the row above".
  const rows = Buffer.from([0, 0b00011011, 2, 0]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header),
    chunk('PLTE', Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 9, 9, 9])), chunk('tRNS', Buffer.from([255, 128])),
    chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('reading a PNG', () => {
  it('gives back what was written', () => {
    const rgba = Uint8Array.from({ length: 5 * 3 * 4 }, (_, i) => (i * 37) % 256);
    expect(decodePng(encodePng({ width: 5, height: 3, rgba }))).toEqual({ width: 5, height: 3, rgba });
  });
  it('reads a palette, its see-through colors and filtered rows', () => {
    const row = [255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 255, 9, 9, 9, 255];
    expect([...decodePng(palettePng())!.rgba]).toEqual([...row, ...row]);
  });
  it('gives nothing for what it cannot read', () => {
    expect(decodePng(Buffer.from('not a picture at all, just some text'))).toBeUndefined();
    const interlaced = encodePng({ width: 1, height: 1, rgba: new Uint8Array(4) });
    interlaced[28] = 1;
    expect(decodePng(interlaced)).toBeUndefined();
  });
});

describe('recipes', () => {
  const shaped = {
    type: 'minecraft:crafting_shaped', category: 'equipment', group: 'swords',
    pattern: ['R', 'R', 'S'], key: { R: 'ruby_mod:ruby', S: '#minecraft:sticks' },
    result: { id: 'ruby_mod:ruby_sword', count: 1, components: { 'minecraft:rarity': 'rare' } },
  };
  it('are read into the grid', () => {
    expect(readRecipe(shaped)).toEqual({
      type: 'shaped', result: 'ruby_mod:ruby_sword', count: 1,
      cells: ['ruby_mod:ruby', '', '', 'ruby_mod:ruby', '', '', '#minecraft:sticks', '', ''],
    });
    expect(readRecipe({ type: 'smelting', ingredient: { item: 'a:ore' }, result: 'a:ingot' })).toEqual({ type: 'smelting', cells: ['a:ore'], result: 'a:ingot', count: 1, ticks: 200, xp: 0 });
  });
  it('are left alone when a place takes one of several things, or the kind is unknown', () => {
    expect(readRecipe({ ...shaped, key: { R: ['a:b', 'a:c'], S: 'a:d' } })).toBeUndefined();
    expect(readRecipe({ type: 'minecraft:smithing_transform', result: { id: 'a:b' } })).toBeUndefined();
    expect(readRecipe({ ...shaped, pattern: ['RX'] })).toBeUndefined();
  });
  it('keep what the view does not show, and the letters they had', () => {
    const form = readRecipe(shaped)!;
    form.cells[1] = 'minecraft:diamond';
    form.count = 2;
    expect(writeRecipe(form, shaped)).toEqual({
      ...shaped, pattern: ['RD', 'R ', 'S '], key: { R: 'ruby_mod:ruby', S: '#minecraft:sticks', D: 'minecraft:diamond' },
      result: { id: 'ruby_mod:ruby_sword', count: 2, components: { 'minecraft:rarity': 'rare' } },
    });
    expect(readRecipe(writeRecipe(form, shaped))).toEqual(form);
  });
  it('keep the older way of writing', () => {
    const old = { type: 'minecraft:crafting_shapeless', ingredients: [{ item: 'a:b' }, { tag: 'c:gems' }], result: { item: 'a:d' } };
    const form = readRecipe(old)!;
    expect(form.cells).toEqual(['a:b', '#c:gems']);
    expect(writeRecipe({ ...form, cells: ['a:b'] }, old)).toEqual({ type: 'minecraft:crafting_shapeless', ingredients: [{ item: 'a:b' }], result: { item: 'a:d' } });
  });
  it('lose the fields of the kind they were when the kind changes', () => {
    const out = writeRecipe({ type: 'blasting', cells: ['a:ore'], result: 'a:ingot', count: 1, ticks: 100, xp: 0.5 }, shaped);
    expect(out).toEqual({ type: 'minecraft:blasting', category: 'equipment', group: 'swords', ingredient: 'a:ore', cookingtime: 100, experience: 0.5, result: { id: 'a:ingot', count: 1, components: { 'minecraft:rarity': 'rare' } } });
  });
  it('are trimmed to what is used, so a small one fits anywhere in the grid', () => {
    const out = writeRecipe({ type: 'shaped', cells: ['', '', '', '', 'a:b', 'a:b', '', 'a:b', 'a:b'], result: 'a:c', count: 1 });
    expect(out).toEqual({ type: 'minecraft:crafting_shaped', pattern: ['BB', 'BB'], key: { B: 'a:b' }, result: { id: 'a:c', count: 1 } });
  });
});

describe('the Visual view', () => {
  it('shows nothing for a mod that has nothing yet', async () => {
    expect(await read(project)).toEqual({ things: [], recipes: [], textures: [], cannotAdd: undefined, problems: [] });
  });

  it('shows what was written by hand or by the AI', async () => {
    await put(`${RES}/assets/ruby_mod/items/ruby.json`, '{"model":{"type":"minecraft:model","model":"ruby_mod:item/ruby"}}');
    await put(`${RES}/assets/ruby_mod/models/item/ruby.json`, '{"parent":"minecraft:item/generated","textures":{"layer0":"ruby_mod:item/ruby_gem"}}');
    await put(`${RES}/assets/ruby_mod/textures/item/ruby_gem.png`, encodePng({ width: 2, height: 2, rgba: new Uint8Array(16).fill(200) }));
    await put(`${RES}/assets/ruby_mod/lang/en_us.json`, '{"item.ruby_mod.ruby":"Ruby","itemGroup.ruby_mod":"Rubies"}');
    await put(`${RES}/assets/ruby_mod/items/ruby_ore.json`, '{"model":{"type":"minecraft:model","model":"ruby_mod:block/ruby_ore"}}');
    await put(`${RES}/assets/ruby_mod/blockstates/ruby_ore.json`, '{"variants":{"":{"model":"ruby_mod:block/ruby_ore"}}}');
    await put(`${RES}/assets/ruby_mod/models/block/ruby_ore.json`, '{"parent":"minecraft:block/cube_all","textures":{"all":"ruby_mod:block/ruby_ore"}}');
    await put(`${RES}/data/ruby_mod/recipe/ruby.json`, '{"type":"minecraft:crafting_shapeless","ingredients":["minecraft:redstone"],"result":{"id":"ruby_mod:ruby"}}');
    await put(`${RES}/data/ruby_mod/recipe/odd.json`, '{"type":"minecraft:smithing_trim"}');
    await put(`${RES}/data/ruby_mod/recipe/broken.json`, '{"type":');
    await put('src/main/java/studio/ruby_mod/Items.java', 'class Items { Object ruby = register("ruby"); }');
    const seen = await read(project);
    expect(seen.things).toEqual([
      { kind: 'item', id: 'ruby_mod:ruby', name: 'Ruby', texture: `${RES}/assets/ruby_mod/textures/item/ruby_gem.png`, textureAt: undefined, inCode: true, visual: false },
      { kind: 'block', id: 'ruby_mod:ruby_ore', name: undefined, texture: undefined, textureAt: `${RES}/assets/ruby_mod/textures/block/ruby_ore.png`, inCode: false, visual: false },
    ]);
    expect(seen.recipes.map((r) => [r.id, r.kind, !!r.form, r.text])).toEqual([
      ['ruby_mod:broken', '', false, '{"type":'],
      ['ruby_mod:odd', 'minecraft:smithing_trim', false, '{"type":"minecraft:smithing_trim"}'],
      ['ruby_mod:ruby', 'minecraft:crafting_shapeless', true, undefined],
    ]);
    expect(seen.textures).toMatchObject([{ path: `${RES}/assets/ruby_mod/textures/item/ruby_gem.png`, id: 'ruby_mod:item/ruby_gem', width: 2, height: 2 }]);
    expect(seen.problems).toHaveLength(1);
    expect(seen.problems[0]).toContain('broken.json');
  });

  it('adds an item and a block with everything the game asks for, and takes them out again', async () => {
    const java = 'src/main/java/studio/ruby_mod/VisualContent.java';
    expect(await change(project, { type: 'add', kind: 'item', name: 'Ruby Sword' })).toBe('ruby_mod:ruby_sword');
    expect(await change(project, { type: 'add', kind: 'block', name: 'Ruby Block' })).toBe('ruby_mod:ruby_block');
    expect(await get(java)).toContain('        item("ruby_sword");\n        block("ruby_block");\n        // Visual view: end.');
    expect((await getJson(`${RES}/fabric.mod.json`)).entrypoints).toEqual({ main: ['studio.ruby_mod.RubyMod', 'studio.ruby_mod.VisualContent'] });
    expect(await getJson(`${RES}/assets/ruby_mod/lang/en_us.json`)).toEqual({ 'item.ruby_mod.ruby_sword': 'Ruby Sword', 'block.ruby_mod.ruby_block': 'Ruby Block' });
    expect(await getJson(`${RES}/data/ruby_mod/loot_table/blocks/ruby_block.json`)).toMatchObject({ type: 'minecraft:block' });
    const seen = await read(project);
    expect(seen.things).toEqual([
      { kind: 'block', id: 'ruby_mod:ruby_block', name: 'Ruby Block', texture: `${RES}/assets/ruby_mod/textures/block/ruby_block.png`, textureAt: undefined, inCode: true, visual: true },
      { kind: 'item', id: 'ruby_mod:ruby_sword', name: 'Ruby Sword', texture: `${RES}/assets/ruby_mod/textures/item/ruby_sword.png`, textureAt: undefined, inCode: true, visual: true },
    ]);
    expect(seen.textures.map((t) => [t.width, t.height])).toEqual([[16, 16], [16, 16]]);
    await expect(change(project, { type: 'add', kind: 'item', name: 'ruby sword' })).rejects.toThrow('already');

    // What someone wrote into the file since stays where it is.
    await writeFile(at(java), (await get(java)).replace('        item("ruby_sword");', '        item("ruby_sword");\n        mine();'));
    await change(project, { type: 'remove', id: 'ruby_mod:ruby_sword' });
    expect(await get(java)).toContain('start. Studio keeps the lines from here to the end mark.\n        mine();\n        block("ruby_block");');
    expect(await exists(`${RES}/assets/ruby_mod/items/ruby_sword.json`)).toBe(false);
    expect(await exists(`${RES}/assets/ruby_mod/textures/item/ruby_sword.png`)).toBe(false);
    expect(await getJson(`${RES}/assets/ruby_mod/lang/en_us.json`)).toEqual({ 'block.ruby_mod.ruby_block': 'Ruby Block' });
    expect((await read(project)).things.map((t) => t.id)).toEqual(['ruby_mod:ruby_block']);
  });

  it('does not add to code whose marks are gone, and only removes what it added', async () => {
    await change(project, { type: 'add', kind: 'item', name: 'Ruby' });
    const java = 'src/main/java/studio/ruby_mod/VisualContent.java';
    await writeFile(at(java), (await get(java)).replace(/^.*Visual view: end.*\n/m, ''));
    expect((await read(project)).cannotAdd).toContain('marks');
    await expect(change(project, { type: 'add', kind: 'item', name: 'Opal' })).rejects.toThrow('marks');
    expect(await exists(`${RES}/assets/ruby_mod/items/opal.json`)).toBe(false);
    await put(`${RES}/assets/ruby_mod/items/pearl.json`, '{}');
    await expect(change(project, { type: 'remove', id: 'ruby_mod:pearl' })).rejects.toThrow("wasn't added in the Visual view");
    expect(await exists(`${RES}/assets/ruby_mod/items/pearl.json`)).toBe(true);
  });

  it('changes a name and keeps every other translation', async () => {
    await put(`${RES}/assets/ruby_mod/lang/en_us.json`, '{"a.b":"C","item.ruby_mod.ruby":"Rubby","z":"Z"}');
    await change(project, { type: 'name', id: 'ruby_mod:ruby', name: ' Ruby ' });
    expect(await get(`${RES}/assets/ruby_mod/lang/en_us.json`)).toBe('{\n  "a.b": "C",\n  "item.ruby_mod.ruby": "Ruby",\n  "z": "Z"\n}\n');
  });

  it('never writes over translations it cannot read', async () => {
    await put(`${RES}/assets/ruby_mod/lang/en_us.json`, '{"a": "b",}');
    await expect(change(project, { type: 'name', id: 'ruby_mod:ruby', name: 'Ruby' })).rejects.toThrow("isn't valid JSON");
    expect(await get(`${RES}/assets/ruby_mod/lang/en_us.json`)).toBe('{"a": "b",}');
  });

  it('saves a recipe, changes it in place and removes it', async () => {
    const path = `${RES}/data/ruby_mod/recipe/ruby.json`;
    const form: StudioRecipeForm = { type: 'shapeless', cells: ['minecraft:redstone', 'minecraft:diamond'], result: 'ruby_mod:ruby', count: 2 };
    expect(await change(project, { type: 'recipe', id: 'ruby_mod:ruby', form })).toBe('ruby_mod:ruby');
    expect(await getJson(path)).toEqual({ type: 'minecraft:crafting_shapeless', ingredients: ['minecraft:redstone', 'minecraft:diamond'], result: { id: 'ruby_mod:ruby', count: 2 } });
    await writeFile(at(path), JSON.stringify({ ...(await getJson(path)), group: 'gems' }));
    expect(await change(project, { type: 'recipe', id: 'ruby_mod:ruby', form: { ...form, count: 3 } })).toBeUndefined();
    expect(await getJson(path)).toMatchObject({ group: 'gems', result: { id: 'ruby_mod:ruby', count: 3 } });
    await expect(change(project, { type: 'recipe', id: 'ruby_mod:ruby', form: { ...form, cells: ['Not An Id'] } })).rejects.toThrow('id');
    await writeFile(at(path), '{"type":"minecraft:smithing_trim"}');
    await expect(change(project, { type: 'recipe', id: 'ruby_mod:ruby', form })).rejects.toThrow("can't show");
    await change(project, { type: 'removeRecipe', id: 'ruby_mod:ruby' });
    expect(await exists(path)).toBe(false);
  });

  it('saves a texture, gives its pixels back, and stays inside the textures of the mod', async () => {
    const path = `${RES}/assets/ruby_mod/textures/item/ruby.png`;
    const rgba = Buffer.from(Uint8Array.from({ length: 2 * 2 * 4 }, (_, i) => i * 9));
    await change(project, { type: 'texture', path, picture: { width: 2, height: 2, rgba: rgba.toString('base64') } });
    expect(await pixels(project, path)).toEqual({ width: 2, height: 2, rgba: rgba.toString('base64') });
    const picture = { width: 1, height: 1, rgba: Buffer.alloc(4).toString('base64') };
    for (const bad of ['project.json', `${RES}/fabric.mod.json`, `${RES}/assets/ruby_mod/textures/../../x.png`, '/tmp/x.png', `${RES}/assets/ruby_mod/textures/a.txt`]) {
      await expect(change(project, { type: 'texture', path: bad, picture })).rejects.toThrow("isn't the path");
    }
    await expect(change(project, { type: 'texture', path, picture: { ...picture, width: 2 } })).rejects.toThrow('wrong number');
    // A link that leads out of the project isn't written through.
    const outside = await mkdtemp(join(tmpdir(), 'xl outside-'));
    await symlink(outside, at(`${RES}/assets/ruby_mod/textures/block`));
    await expect(change(project, { type: 'texture', path: `${RES}/assets/ruby_mod/textures/block/x.png`, picture })).rejects.toThrow('leads out');
    await rm(outside, { recursive: true });
  });
});
