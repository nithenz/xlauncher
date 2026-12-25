import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkFiles, checkRegistered } from '../src/main/core/studio/check';
import { encodePng } from '../src/main/core/studio/png';
import type { Reference } from '../src/main/core/studio/reference';
import { readReport } from '../src/main/core/studio/server';
import { writeFiles } from './studio-kit';

let dir: string;
beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), 'xl studio check-'))));
afterEach(() => rm(dir, { recursive: true, force: true }));

/** A game that has these files and nothing else. */
const game = (paths: string[]): Reference => ({
  search: async () => ({ paths: [], total: 0 }),
  read: async () => undefined,
  family: async () => undefined, names: async () => [],
  has: async (path) => paths.includes(path),
});

/** The files of the game that the checks look for, laid out as Minecraft 26.1 has them, and a few things to name. */
const GAME = game([
  'assets/minecraft/items/stick.json', 'assets/minecraft/items/diamond.json', 'assets/minecraft/items/redstone.json',
  'assets/minecraft/models/item/generated.json', 'assets/minecraft/models/block/cube_all.json',
  'assets/minecraft/textures/item/stick.png', 'assets/minecraft/textures/block/stone.png',
  'assets/minecraft/blockstates/stone.json', 'data/minecraft/loot_table/blocks/stone.json', 'data/minecraft/recipe/stick.json',
  'data/minecraft/tags/item/planks.json', 'data/minecraft/tags/block/planks.json', 'data/minecraft/tags/block/mineable/pickaxe.json',
]);

const json = (value: unknown) => JSON.stringify(value);
const res = 'src/main/resources';
const png = encodePng({ width: 1, height: 1, rgba: new Uint8Array([255, 0, 0, 255]) });

/** A mod with an item, a block, a recipe and a tag, with every file each of them needs. */
const WHOLE: Record<string, string> = {
  [`${res}/fabric.mod.json`]: json({ schemaVersion: 1, id: 'ruby', entrypoints: { main: ['studio.ruby.Ruby'], client: [{ value: 'studio.ruby.RubyClient::start' }] }, mixins: ['ruby.mixins.json'], icon: 'assets/ruby/icon.png' }),
  [`${res}/ruby.mixins.json`]: json({ package: 'studio.ruby.mixin' }),
  'src/main/java/studio/ruby/Ruby.java': 'package studio.ruby; public class Ruby {}',
  'src/client/java/studio/ruby/RubyClient.java': 'package studio.ruby; public class RubyClient {}',
  [`${res}/assets/ruby/lang/en_us.json`]: json({ 'item.ruby.ruby': 'Ruby', 'block.ruby.ruby_block': 'Block of Ruby', 'itemGroup.ruby.all': 'Ruby' }),
  [`${res}/assets/ruby/items/ruby.json`]: json({ model: { type: 'minecraft:model', model: 'ruby:item/ruby' } }),
  [`${res}/assets/ruby/items/ruby_block.json`]: json({ model: { type: 'minecraft:model', model: 'ruby:block/ruby_block' } }),
  [`${res}/assets/ruby/models/item/ruby.json`]: json({ parent: 'minecraft:item/generated', textures: { layer0: 'ruby:item/ruby' } }),
  [`${res}/assets/ruby/models/block/ruby_block.json`]: json({ parent: 'block/cube_all', textures: { all: 'ruby:block/ruby_block', particle: '#all' } }),
  [`${res}/assets/ruby/blockstates/ruby_block.json`]: json({ variants: { '': { model: 'ruby:block/ruby_block' } } }),
  [`${res}/data/ruby/loot_table/blocks/ruby_block.json`]: json({ type: 'minecraft:block', pools: [{ rolls: 1, entries: [{ type: 'minecraft:item', name: 'ruby:ruby_block' }, { type: 'minecraft:tag', name: 'minecraft:planks' }] }] }),
  [`${res}/data/ruby/recipe/ruby.json`]: json({ type: 'minecraft:crafting_shaped', category: 'misc', pattern: [' r ', 'rdr', ' r '], key: { r: 'minecraft:redstone', d: ['minecraft:diamond', '#minecraft:planks'] }, result: { id: 'ruby:ruby', count: 1 } }),
  [`${res}/data/ruby/recipe/machine.json`]: json({ type: 'othermod:crushing', input: 'othermod:whatever', fluid: 'othermod:steam' }),
  [`${res}/data/minecraft/tags/block/mineable/pickaxe.json`]: json({ values: ['ruby:ruby_block', '#minecraft:planks', { id: 'othermod:ore', required: false }] }),
};
const PICTURES = [`${res}/assets/ruby/textures/item/ruby.png`, `${res}/assets/ruby/textures/block/ruby_block.png`, `${res}/assets/ruby/icon.png`];

async function check(changes: Record<string, string | undefined> = {}, reference = GAME, pictures = PICTURES) {
  const files = { ...WHOLE, ...changes };
  await rm(join(dir, 'src'), { recursive: true, force: true });
  await writeFiles(dir, Object.fromEntries(Object.entries(files).filter((file): file is [string, string] => file[1] !== undefined)));
  for (const picture of pictures) {
    await writeFiles(dir, { [picture]: '' });
    await writeFile(join(dir, picture), png);
  }
  return checkFiles({ dir, modId: 'ruby', reference });
}

describe("checking a mod's files", () => {
  it('has nothing to say about a mod with everything in place', async () => {
    expect(await check()).toEqual([]);
  });

  it('only remarks, and never calls anything a mistake', async () => {
    const found = await check({ [`${res}/assets/ruby/items/ruby.json`]: '{ "model": ' });
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((p) => p.error === false && p.line === 0)).toBe(true);
  });

  it('finds an item without a model, a texture or a name', async () => {
    const without = await check({ [`${res}/assets/ruby/models/item/ruby.json`]: undefined });
    expect(without).toEqual([{ file: `${res}/assets/ruby/items/ruby.json`, line: 0, error: false, text: expect.stringContaining('no assets/ruby/models/item/ruby.json') }]);

    const texture = await check({}, GAME, PICTURES.slice(1));
    expect(texture).toEqual([expect.objectContaining({ file: `${res}/assets/ruby/models/item/ruby.json`, text: expect.stringContaining('no assets/ruby/textures/item/ruby.png') })]);

    const name = await check({ [`${res}/assets/ruby/lang/en_us.json`]: json({ 'block.ruby.ruby_block': 'Block of Ruby' }) });
    expect(name).toEqual([expect.objectContaining({ file: `${res}/assets/ruby/lang/en_us.json`, text: expect.stringContaining('"item.ruby.ruby" is missing') })]);

    const definition = await check({ [`${res}/assets/ruby/items/ruby.json`]: undefined });
    expect(definition.map((p) => p.text)).toEqual([
      expect.stringContaining('names an item ruby, which has no definition'),
      expect.stringContaining('the item ruby:ruby, which has no definition'),
    ]);
  });

  it('finds a block without states, a name, a model or anything to drop', async () => {
    const drops = await check({ [`${res}/data/ruby/loot_table/blocks/ruby_block.json`]: undefined });
    expect(drops).toEqual([expect.objectContaining({ text: expect.stringContaining('drops nothing') })]);

    const states = await check({ [`${res}/assets/ruby/blockstates/ruby_block.json`]: undefined });
    expect(states.map((p) => p.text)).toEqual([
      expect.stringContaining('names a block ruby_block, which has no block states'),
      expect.stringContaining('lists ruby:ruby_block, and there is no such block'),
    ]);

    const model = await check({ [`${res}/assets/ruby/blockstates/ruby_block.json`]: json({ variants: { '': { model: 'ruby:block/rubby_block' } } }) });
    expect(model).toEqual([expect.objectContaining({ text: expect.stringContaining('names the model ruby:block/rubby_block') })]);

    const parent = await check({ [`${res}/assets/ruby/models/block/ruby_block.json`]: json({ parent: 'minecraft:block/cube_everything', textures: { all: 'minecraft:block/stone' } }) });
    expect(parent).toEqual([expect.objectContaining({ text: expect.stringContaining('Its parent is minecraft:block/cube_everything') })]);
  });

  it('finds a recipe, a loot table or a tag that names what nobody has', async () => {
    const recipe = await check({
      [`${res}/data/ruby/recipe/ruby.json`]: json({ type: 'minecraft:crafting_shaped', pattern: ['rx'], key: { r: 'minecraft:redstone_dust', d: '#c:gems/diamond' }, result: { id: 'ruby:rubby' } }),
    });
    expect(recipe.map((p) => p.text)).toEqual([
      expect.stringContaining('the item minecraft:redstone_dust, which neither the game nor a mod of the instance has'),
      expect.stringContaining('the tag #c:gems/diamond'),
      expect.stringContaining('the item ruby:rubby, which has no definition'),
      expect.stringContaining('uses "x"'),
      expect.stringContaining('explains "d"'),
    ]);

    const loot = await check({ [`${res}/data/ruby/loot_table/blocks/ruby_block.json`]: json({ pools: [{ entries: [{ type: 'minecraft:item', name: 'ruby:ruby_ore' }] }] }) });
    expect(loot).toEqual([expect.objectContaining({ text: expect.stringContaining('It gives the item ruby:ruby_ore') })]);

    const tag = await check({ [`${res}/data/minecraft/tags/block/mineable/pickaxe.json`]: json({ values: ['ruby:ruby_ore', '#minecraft:stones'] }) });
    expect(tag.map((p) => p.text)).toEqual([expect.stringContaining('lists ruby:ruby_ore'), expect.stringContaining('lists #minecraft:stones, and there is no such tag')]);
  });

  it('finds what the mod says about itself and has not got', async () => {
    const found = await check({
      'src/client/java/studio/ruby/RubyClient.java': undefined,
      [`${res}/ruby.mixins.json`]: undefined,
      [`${res}/assets/ruby/lang/en_us.json`]: '{ "item.ruby.ruby": "Ruby", }',
    }, GAME, PICTURES.slice(0, 2));
    expect(found.map((p) => p.text)).toEqual(expect.arrayContaining([
      expect.stringContaining("isn't valid JSON"),
      expect.stringContaining('The entry point studio.ruby.RubyClient::start has no code'),
      expect.stringContaining('"mixins" lists ruby.mixins.json'),
      expect.stringContaining('"icon" is assets/ruby/icon.png'),
    ]));
    const mixed = await check({
      [`${res}/ruby.mixins.json`]: json({ refmap: 'ruby.refmap.json', mixins: ['ItemMixin'], client: ['ScreenMixin'] }),
    });
    expect(mixed.map((p) => p.text)).toEqual([expect.stringContaining('It has no "package"'), expect.stringContaining('"refmap" names a file that only Gradle makes')]);
    const listed = await check({
      [`${res}/ruby.mixins.json`]: json({ package: 'studio.ruby.mixin', mixins: ['ItemMixin', 'gone.BlockMixin'], client: ['ScreenMixin'] }),
      'src/main/java/studio/ruby/mixin/ItemMixin.java': 'package studio.ruby.mixin; class ItemMixin {}',
      'src/client/java/studio/ruby/mixin/ScreenMixin.java': 'package studio.ruby.mixin; class ScreenMixin {}',
    });
    expect(listed).toEqual([expect.objectContaining({ file: `${res}/ruby.mixins.json`, text: expect.stringContaining('"mixins" lists gone.BlockMixin, and there is no studio/ruby/mixin/gone/BlockMixin.java') })]);
    await writeFile(join(dir, PICTURES[0]!), 'not a picture');
    expect((await checkFiles({ dir, modId: 'ruby', reference: GAME })).map((p) => p.text)).toEqual(expect.arrayContaining([expect.stringContaining("isn't a PNG picture")]));
  });

  it('leaves out what it would have to guess when the game is laid out another way', async () => {
    // A game without any of the files the checks go by: only what needs none of them is still said.
    const found = await check({
      [`${res}/assets/ruby/models/item/ruby.json`]: undefined,
      [`${res}/data/ruby/loot_table/blocks/ruby_block.json`]: undefined,
      [`${res}/data/ruby/recipe/ruby.json`]: json({ type: 'minecraft:crafting_shapeless', ingredients: ['minecraft:nothing'], result: { id: 'ruby:nothing' } }),
      [`${res}/ruby.mixins.json`]: undefined,
    }, game([]));
    expect(found).toEqual([expect.objectContaining({ text: expect.stringContaining('"mixins" lists ruby.mixins.json') })]);
  });

  it('stops after the first forty', async () => {
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, n) => [`${res}/assets/ruby/items/gem_${n}.json`, json({ model: { type: 'minecraft:model', model: 'ruby:item/ruby' } })]));
    const found = await check(many);
    expect(found).toHaveLength(41);
    expect(found.at(-1)!.text).toBe("… and 20 more remarks about the mod's files.");
  });
});

describe("reading a server's report", () => {
  it('takes each test with how it went, whatever the quotes hold', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<testsuite name="Game Tests" timestamp="2026-12-25T01:00:00">
  <testcase classname="ruby_tests:a" name="ruby_tests:a" time="0.25"/>
  <testcase classname="ruby_tests:b" name="ruby_tests:b" time="1.0">
    <failure message="(1, 2, 3) Expected &lt;ruby&gt; &amp; got &quot;air&quot; -> none"/>
  </testcase>
  <testcase name="ruby_tests:c" time="0.05"><skipped message="Timed out"/></testcase>
  <testcase name="ruby_tests:d"><error message="boom">at a.b.C</error></testcase>
</testsuite>`;
    expect(readReport(xml)).toEqual([
      { name: 'ruby_tests:a', ok: true, required: true, seconds: 0.25 },
      { name: 'ruby_tests:b', ok: false, required: true, seconds: 1, message: '(1, 2, 3) Expected <ruby> & got "air" -> none' },
      { name: 'ruby_tests:c', ok: false, required: false, seconds: 0.05, message: 'Timed out' },
      { name: 'ruby_tests:d', ok: false, required: true, message: 'boom' },
    ]);
    expect(readReport('')).toEqual([]);
    expect(readReport('not a report at all')).toEqual([]);
  });
});

describe('holding what the server says is registered against the files', () => {
  it('finds what has no file at all, and leaves what checkFiles says already', async () => {
    await check();
    const input = { dir, modId: 'ruby', reference: GAME };
    expect(await checkRegistered(input, { items: ['ruby:ruby', 'ruby:ruby_block', 'minecraft:stick'], blocks: ['ruby:ruby_block'] })).toEqual([]);
    const found = await checkRegistered(input, { items: ['ruby:ruby', 'ruby:wand', 'ruby:lamp'], blocks: ['ruby:lamp', 'ruby:crop'] });
    expect(found.map((p) => p.text)).toEqual([
      expect.stringContaining('registers the item ruby:wand, which has no definition'),
      expect.stringContaining('"item.ruby.wand" is missing'),
      expect.stringContaining('registers the item ruby:lamp, which has no definition'),
      expect.stringContaining('"block.ruby.lamp" is missing'),
      expect.stringContaining('registers the block ruby:lamp, which has no block states'),
      expect.stringContaining('ruby:lamp has no loot table'),
      expect.stringContaining('registers the block ruby:crop, which has no block states'),
      expect.stringContaining('"block.ruby.crop" is missing'),
      expect.stringContaining('ruby:crop has no loot table'),
    ]);
    expect(found.every((p) => !p.error)).toBe(true);
  });
});
