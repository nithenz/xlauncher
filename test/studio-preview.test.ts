import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { encodePng, type Picture } from '../src/main/core/studio/png';
import { readPng } from '../src/main/core/studio/unpng';
import { previewModel } from '../src/main/core/studio/preview';

const solid = (r: number, g: number, b: number, a = 255): Buffer => encodePng({ width: 2, height: 2, rgba: new Uint8Array([r, g, b, a, r, g, b, a, r, g, b, a, r, g, b, a]) });
const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const files = (all: Record<string, Buffer>) => async (path: string) => all[path];
const at = (picture: Picture, x: number, y: number) => [...picture.rgba.subarray((y * picture.width + x) * 4, (y * picture.width + x) * 4 + 4)];

const cube = { parent: 'block/block', elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: Object.fromEntries(['down', 'up', 'north', 'south', 'west', 'east'].map((face) => [face, { texture: `#${face}` }])) }] };
const WORLD = {
  'assets/minecraft/models/block/block.json': json({ display: {} }),
  'assets/minecraft/models/block/cube.json': json(cube),
  'assets/minecraft/models/item/generated.json': json({ parent: 'builtin/generated' }),
  'assets/ruby/textures/block/red.png': solid(200, 0, 0),
  'assets/ruby/textures/block/green.png': solid(0, 200, 0),
  'assets/ruby/textures/block/blue.png': solid(0, 0, 200),
};

describe('reading a PNG', () => {
  it('gets back the pixels that were written', () => {
    const picture = { width: 3, height: 2, rgba: new Uint8Array([1, 2, 3, 255, 4, 5, 6, 128, 7, 8, 9, 0, 10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255]) };
    expect(readPng(encodePng(picture))).toEqual(picture);
    expect(readPng(Buffer.from('not a picture, however long it is made to look'))).toBeUndefined();
  });

  it('reads a palette, and rows that were filtered', () => {
    const chunk = (type: string, data: Buffer) => {
      const out = Buffer.alloc(data.length + 12);
      out.writeUInt32BE(data.length, 0);
      out.write(type, 4, 'latin1');
      data.copy(out, 8);
      return out;
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(4, 0);
    header.writeUInt32BE(2, 4);
    // Two bits for each pixel, which name a color of the palette.
    header.set([2, 3, 0, 0, 0], 8);
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header),
      chunk('PLTE', Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255])), chunk('tRNS', Buffer.from([255, 0])),
      // The second row says "the same as the one above".
      chunk('IDAT', deflateSync(Buffer.from([0, 0b00011000, 2, 0]))), chunk('IEND', Buffer.alloc(0)),
    ]);
    const read = readPng(png)!;
    expect(at(read, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(at(read, 1, 0)).toEqual([0, 255, 0, 0]);
    expect(at(read, 2, 0)).toEqual([0, 0, 255, 255]);
    expect(at(read, 2, 1)).toEqual([0, 0, 255, 255]);
  });
});

describe('a picture of a model', () => {
  it('shows a block from above, with its north side on the right and its east side on the left', async () => {
    const read = files({
      ...WORLD,
      'assets/ruby/models/block/crusher.json': json({ parent: 'minecraft:block/cube', textures: { up: 'ruby:block/red', north: 'ruby:block/green', east: 'ruby:block/blue', south: '#up', west: '#up', down: '#up' } }),
    });
    const preview = (await previewModel('ruby:block/crusher', read))!;
    expect(preview).toMatchObject({ kind: 'boxes', notes: [], picture: { width: 256, height: 256 } });
    const { picture } = preview;
    // The top is as bright as its texture, and the sides are shaded as the game shades them.
    expect(at(picture, 128, 60)).toEqual([200, 0, 0, 255]);
    expect(at(picture, 180, 170)).toEqual([0, 160, 0, 255]);
    expect(at(picture, 76, 170)).toEqual([0, 0, 120, 255]);
    // Around the block there is nothing.
    expect(at(picture, 4, 4)).toEqual([0, 0, 0, 0]);
    expect(at(picture, 250, 250)).toEqual([0, 0, 0, 0]);
  });

  it('draws boxes where they are, the part of the texture they cover, and holes where the texture has them', async () => {
    const half = encodePng({ width: 2, height: 2, rgba: new Uint8Array([250, 250, 250, 255, 250, 250, 250, 255, 50, 50, 50, 255, 50, 50, 50, 255]) });
    const read = files({
      ...WORLD,
      'assets/ruby/textures/block/half.png': half,
      'assets/ruby/textures/block/glass.png': solid(0, 0, 0, 0),
      // A slab: the lower half of a block. Its sides show the lower half of their texture.
      'assets/ruby/models/block/slab.json': json({ textures: { all: 'ruby:block/half' }, elements: [{ from: [0, 0, 0], to: [16, 8, 16], faces: { up: { texture: '#all', uv: [0, 0, 16, 8] }, north: { texture: '#all' }, east: { texture: '#all' } } }] }),
      'assets/ruby/models/block/pane.json': json({ textures: { all: 'ruby:block/glass' }, elements: [{ from: [0, 0, 0], to: [16, 16, 16], shade: false, faces: { up: { texture: '#all' }, north: { texture: '#all' } } }] }),
    });
    const slab = (await previewModel('ruby:block/slab', read))!;
    expect(slab.notes).toEqual([]);
    // Nothing where the upper half of a block would be, the top lower down, and the dark half of the texture on the sides.
    expect(at(slab.picture, 128, 60)).toEqual([0, 0, 0, 0]);
    expect(at(slab.picture, 128, 110)).toEqual([250, 250, 250, 255]);
    expect(at(slab.picture, 180, 190)).toEqual([40, 40, 40, 255]);
    const pane = (await previewModel('ruby:block/pane', read))!;
    expect(pane.picture.rgba.every((value) => value === 0)).toBe(true);
  });

  it('shows a flat item as its layers, and says what it could not find', async () => {
    const read = files({
      ...WORLD,
      'assets/ruby/models/item/ruby.json': json({ parent: 'minecraft:item/generated', textures: { layer0: 'ruby:block/red' } }),
      'assets/ruby/models/item/broken.json': json({ parent: 'minecraft:item/generated', textures: { layer0: 'ruby:item/nothing' } }),
      'assets/ruby/models/block/lost.json': json({ parent: 'minecraft:block/cube', textures: { up: 'ruby:block/red' } }),
      'assets/ruby/models/block/orphan.json': json({ parent: 'ruby:block/nowhere' }),
      'assets/ruby/models/block/chest.json': json({ parent: 'builtin/entity' }),
    });
    const flat = (await previewModel('ruby:item/ruby', read))!;
    expect(flat).toMatchObject({ kind: 'flat', notes: [], picture: { width: 256, height: 256 } });
    expect(at(flat.picture, 100, 100)).toEqual([200, 0, 0, 255]);

    expect((await previewModel('ruby:item/broken', read))!.notes).toEqual([expect.stringContaining('no assets/ruby/textures/item/nothing.png')]);
    const lost = (await previewModel('ruby:block/lost', read))!;
    expect(lost.notes).toEqual(expect.arrayContaining([expect.stringContaining('"#north", which it gives no picture for')]));
    // What the game shows for a texture that isn't there.
    expect([[248, 0, 248, 255], [0, 0, 0, 255]].map((c) => c.map((v) => Math.round(v * 0.8)).with(3, 255))).toContainEqual(at(lost.picture, 180, 170));
    expect((await previewModel('ruby:block/orphan', read))!.notes).toEqual(expect.arrayContaining([expect.stringContaining("parent ruby:block/nowhere isn't there")]));
    expect((await previewModel('ruby:block/chest', read))!.notes).toEqual(expect.arrayContaining([expect.stringContaining('draws in code')]));
    expect(await previewModel('ruby:block/none', read)).toBeUndefined();
  });
});
