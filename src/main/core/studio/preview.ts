import { enlarge, type Picture } from './png';
import { readPng } from './unpng';

/**
 * Draws a block or item model as the game's inventory shows it, without the game: the boxes of the
 * model with their textures, seen from above and from one corner. It is for the AI in Studio to
 * look at what it made, and catch a texture on the wrong side or a box in the wrong place.
 *
 * It draws what a model file says and nothing more: no tints, such as the green of grass, no
 * animation, and nothing for the few things the game draws in code, such as chests and banners.
 */

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Vec = [number, number, number];
const isObject = (value: Json | undefined): value is { [key: string]: Json } => typeof value === 'object' && value !== null && !Array.isArray(value);
const isVec = (value: Json | undefined): value is Vec => Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === 'number' && Number.isFinite(n));

/** Reads one of the mod's or the game's files by its name inside a jar, such as assets/ruby/models/block/crusher.json. */
export type Read = (path: string) => Promise<Buffer | undefined>;

export interface Preview {
  picture: Picture;
  /** What kind of model it turned out to be. */
  kind: 'boxes' | 'flat';
  /** What it couldn't draw as the file asks: a texture that isn't there, a parent it couldn't find. */
  notes: string[];
}

const SIZE = 256;
const FACES = ['down', 'up', 'north', 'south', 'west', 'east'] as const;
type Face = (typeof FACES)[number];
/** How bright each side is drawn, as the game shades them. */
const SHADE: Record<Face, number> = { up: 1, down: 0.5, north: 0.8, south: 0.8, west: 0.6, east: 0.6 };

/** "ruby:block/crusher" as its two parts. A name without a namespace is the game's own. */
function id(text: string): [namespace: string, path: string] {
  const at = text.indexOf(':');
  return at < 0 ? ['minecraft', text] : [text.slice(0, at), text.slice(at + 1)];
}

/** The four corners of one side of a box, in the order its texture goes: top left, top right, bottom right, bottom left, seen from outside. */
function corners(face: Face, [x1, y1, z1]: Vec, [x2, y2, z2]: Vec): [Vec, Vec, Vec, Vec] {
  switch (face) {
    case 'north': return [[x2, y2, z1], [x1, y2, z1], [x1, y1, z1], [x2, y1, z1]];
    case 'south': return [[x1, y2, z2], [x2, y2, z2], [x2, y1, z2], [x1, y1, z2]];
    case 'west': return [[x1, y2, z1], [x1, y2, z2], [x1, y1, z2], [x1, y1, z1]];
    case 'east': return [[x2, y2, z2], [x2, y2, z1], [x2, y1, z1], [x2, y1, z2]];
    case 'up': return [[x1, y2, z1], [x2, y2, z1], [x2, y2, z2], [x1, y2, z2]];
    case 'down': return [[x1, y1, z2], [x2, y1, z2], [x2, y1, z1], [x1, y1, z1]];
  }
}

/** The part of its texture a side shows when the model doesn't say: the part its place in the block covers. */
function usual(face: Face, [x1, y1, z1]: Vec, [x2, y2, z2]: Vec): [number, number, number, number] {
  switch (face) {
    case 'north': return [16 - x2, 16 - y2, 16 - x1, 16 - y1];
    case 'south': return [x1, 16 - y2, x2, 16 - y1];
    case 'west': return [z1, 16 - y2, z2, 16 - y1];
    case 'east': return [16 - z2, 16 - y2, 16 - z1, 16 - y1];
    case 'up': return [x1, z1, x2, z2];
    case 'down': return [x1, 16 - z2, x2, 16 - z1];
  }
}

const turn = (angle: number) => [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)] as const;

/** Turns a point around a line through another point, as a box that is set at an angle asks. */
function turned([x, y, z]: Vec, [ox, oy, oz]: Vec, axis: string, angle: number): Vec {
  const [c, s] = turn(angle);
  const [a, b, d] = [x - ox, y - oy, z - oz];
  if (axis === 'x') return [x, oy + b * c - d * s, oz + b * s + d * c];
  if (axis === 'y') return [ox + a * c + d * s, y, oz - a * s + d * c];
  return [ox + a * c - b * s, oy + a * s + b * c, z];
}

/** Where a point of the model is in the picture, and how near it is. The view is the one the game shows a block from in an inventory. */
function seen([x, y, z]: Vec): Vec {
  const [cy, sy] = turn(225);
  const [cx, sx] = turn(30);
  const [a, b, d] = [x - 8, y - 8, z - 8];
  const [across, back] = [a * cy + d * sy, -a * sy + d * cy];
  const scale = SIZE / 27;
  return [SIZE / 2 + across * scale, SIZE / 2 - (b * cx - back * sx) * scale, b * sx + back * cx];
}

/** A square of two colors, which is what the game shows for a texture it can't find. */
const MISSING: Picture = { width: 2, height: 2, rgba: new Uint8Array([248, 0, 248, 255, 0, 0, 0, 255, 0, 0, 0, 255, 248, 0, 248, 255]) };

/** Draws a model by its name, such as ruby:block/crusher. Nothing, when there is no such model. */
export async function previewModel(model: string, read: Read): Promise<Preview | undefined> {
  const notes: string[] = [];
  const textures: Record<string, string> = {};
  let elements: Json[] | undefined;
  let flat = false;
  let found = false;
  for (let name: string | undefined = model, depth = 0; name; depth++) {
    if (name.replace(/^minecraft:/, '') === 'builtin/generated') {
      flat = true;
      break;
    }
    if (name.replace(/^minecraft:/, '').startsWith('builtin/')) {
      notes.push(`It is built on ${name}, which the game draws in code, so there is nothing here to draw it from.`);
      break;
    }
    const [namespace, path] = id(name);
    const data = depth > 30 ? undefined : await read(`assets/${namespace}/models/${path}.json`);
    let json: Json | undefined;
    try {
      json = data && (JSON.parse(data.toString('utf8')) as Json);
    } catch {
      json = undefined;
    }
    if (!isObject(json)) {
      if (!found) return undefined;
      notes.push(`Its parent ${name} isn't there, or can't be read.`);
      break;
    }
    found = true;
    // What a model says counts over what the one it is built on says.
    if (isObject(json.textures)) for (const [key, value] of Object.entries(json.textures)) if (typeof value === 'string' && !(key in textures)) textures[key] = value;
    if (!elements && Array.isArray(json.elements)) elements = json.elements;
    name = typeof json.parent === 'string' ? json.parent : undefined;
  }

  const loaded = new Map<string, Picture>();
  /** The texture a model means by a name such as "#side", which may stand for another name. */
  const texture = async (named: string): Promise<Picture> => {
    let now = named;
    for (let hops = 0; now.startsWith('#') && hops < 20; hops++) now = textures[now.slice(1)] ?? '';
    if (!now || now.startsWith('#')) {
      if (!notes.some((note) => note.includes(`"${named}"`))) notes.push(`It uses the texture "${named}", which it gives no picture for.`);
      return MISSING;
    }
    const before = loaded.get(now);
    if (before) return before;
    const [namespace, path] = id(now);
    const data = await read(`assets/${namespace}/textures/${path}.png`);
    let picture = data && readPng(data);
    if (!picture) {
      notes.push(`The texture ${now} ${data ? "can't be read as a PNG" : `isn't there: there is no assets/${namespace}/textures/${path}.png`}. The game shows purple and black in its place.`);
      picture = MISSING;
    } else if (picture.height > picture.width && picture.height % picture.width === 0) {
      // An animated texture is its frames one under the other. The first is shown.
      picture = { width: picture.width, height: picture.width, rgba: picture.rgba.subarray(0, picture.width * picture.width * 4) };
    }
    loaded.set(now, picture);
    return picture;
  };

  if (!elements) {
    if (!flat) notes.push('It has no boxes of its own and is built on nothing that has, so there is nothing to draw.');
    // A flat item is its layers one over the other.
    let picture: Picture | undefined;
    for (let layer = 0; flat && `layer${layer}` in textures; layer++) {
      const next = await texture(`#layer${layer}`);
      if (!picture) picture = { ...next, rgba: Uint8Array.from(next.rgba) };
      else if (next.width === picture.width && next.height === picture.height) {
        for (let at = 0; at < next.rgba.length; at += 4) if (next.rgba[at + 3]! >= 128) picture.rgba.set(next.rgba.subarray(at, at + 4), at);
      }
    }
    if (flat && !picture) notes.push('It is a flat item without a "layer0" texture, so it shows nothing.');
    picture ??= MISSING;
    return { picture: enlarge(picture, Math.max(1, Math.floor(SIZE / Math.max(picture.width, picture.height)))), kind: 'flat', notes };
  }

  const rgba = new Uint8Array(SIZE * SIZE * 4);
  const nearness = new Float32Array(SIZE * SIZE).fill(-Infinity);
  /** Fills one triangle of a side, pixel by pixel, wherever nothing nearer was drawn yet. */
  const fill = (p: [Vec, Vec, Vec], uv: [[number, number], [number, number], [number, number]], picture: Picture, shade: number) => {
    const [[ax, ay, az], [bx, by, bz], [cx, cy, cz]] = p;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-6) return;
    const [left, right] = [Math.max(0, Math.floor(Math.min(ax, bx, cx))), Math.min(SIZE - 1, Math.ceil(Math.max(ax, bx, cx)))];
    const [top, bottom] = [Math.max(0, Math.floor(Math.min(ay, by, cy))), Math.min(SIZE - 1, Math.ceil(Math.max(ay, by, cy)))];
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const [px, py] = [x + 0.5, y + 0.5];
        const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
        const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const near = w0 * az + w1 * bz + w2 * cz;
        const at = y * SIZE + x;
        if (near <= nearness[at]!) continue;
        const u = Math.min(15.999, Math.max(0, w0 * uv[0][0] + w1 * uv[1][0] + w2 * uv[2][0]));
        const v = Math.min(15.999, Math.max(0, w0 * uv[0][1] + w1 * uv[1][1] + w2 * uv[2][1]));
        const from = (Math.floor((v / 16) * picture.height) * picture.width + Math.floor((u / 16) * picture.width)) * 4;
        // What is see-through in the texture is a hole in the side.
        if (picture.rgba[from + 3]! < 26) continue;
        nearness[at] = near;
        rgba.set([picture.rgba[from]! * shade, picture.rgba[from + 1]! * shade, picture.rgba[from + 2]! * shade, 255], at * 4);
      }
    }
  };

  let drawn = 0;
  for (const element of elements) {
    if (!isObject(element) || !isVec(element.from) || !isVec(element.to) || !isObject(element.faces)) continue;
    const { from, to, faces } = element;
    const rotation = isObject(element.rotation) && isVec(element.rotation.origin) && typeof element.rotation.axis === 'string' && typeof element.rotation.angle === 'number' ? element.rotation : undefined;
    for (const face of FACES) {
      const side = faces[face];
      if (!isObject(side) || typeof side.texture !== 'string') continue;
      const picture = await texture(side.texture);
      const [u1, v1, u2, v2] = Array.isArray(side.uv) && side.uv.length === 4 && side.uv.every((n) => typeof n === 'number') ? (side.uv as number[]) as [number, number, number, number] : usual(face, from, to);
      let around: [number, number][] = [[u1, v1], [u2, v1], [u2, v2], [u1, v2]];
      // A side can show its texture turned by quarters.
      const quarters = typeof side.rotation === 'number' ? Math.round(side.rotation / 90) & 3 : 0;
      around = around.map((_, n) => around[(n + 4 - quarters) % 4]!);
      const points = corners(face, from, to).map((corner) => seen(rotation ? turned(corner, rotation.origin as Vec, rotation.axis as string, rotation.angle as number) : corner));
      const shade = element.shade === false ? 1 : SHADE[face];
      fill([points[0]!, points[1]!, points[2]!], [around[0]!, around[1]!, around[2]!], picture, shade);
      fill([points[0]!, points[2]!, points[3]!], [around[0]!, around[2]!, around[3]!], picture, shade);
      drawn++;
    }
  }
  if (!drawn) notes.push('None of its boxes has a side with a texture, so nothing shows.');
  return { picture: { width: SIZE, height: SIZE, rgba }, kind: 'boxes', notes };
}
