import { inflateSync } from 'node:zlib';
import { pngSize, type Picture } from './png';

/**
 * Reads PNG pictures, for drawing a model with its textures on it. It is kept apart from what
 * writes them, which is all that drawing a texture needs.
 */

/** How many values a pixel is made of, for each way a PNG can write its colors. */
const VALUES: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/**
 * Reads a PNG into its pixels. It reads what textures are: any colors a PNG can have, eight or
 * sixteen bits each or a palette, not interlaced. Nothing, when the file isn't one of those.
 */
export function readPng(data: Buffer): Picture | undefined {
  const size = pngSize(data);
  if (!size || data.length < 33) return undefined;
  const { width, height } = size;
  const [depth, kind, , , interlaced] = data.subarray(24, 29);
  const values = VALUES[kind!];
  if (!values || interlaced || !width || !height || width > 4096 || height > 4096 || ![1, 2, 4, 8, 16].includes(depth!)) return undefined;
  const parts: Buffer[] = [];
  let palette: Buffer | undefined;
  let clear: Buffer | undefined;
  for (let at = 8; at + 12 <= data.length;) {
    const length = data.readUInt32BE(at);
    const type = data.toString('latin1', at + 4, at + 8);
    const body = data.subarray(at + 8, at + 8 + length);
    if (type === 'IDAT') parts.push(body);
    else if (type === 'PLTE') palette = body;
    else if (type === 'tRNS') clear = body;
    else if (type === 'IEND') break;
    at += length + 12;
  }
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(parts));
  } catch {
    return undefined;
  }
  // How many bytes a pixel takes, at least one, and how many a row does.
  const step = Math.max(1, (values * depth!) / 8);
  const row = Math.ceil((width * values * depth!) / 8);
  if (raw.length < (row + 1) * height) return undefined;
  const lines = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)]!;
    for (let x = 0; x < row; x++) {
      const left = x >= step ? lines[y * row + x - step]! : 0;
      const up = y ? lines[(y - 1) * row + x]! : 0;
      const corner = y && x >= step ? lines[(y - 1) * row + x - step]! : 0;
      const guess = filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1
        : filter === 4 ? ((p) => (Math.abs(p - left) <= Math.abs(p - up) && Math.abs(p - left) <= Math.abs(p - corner) ? left : Math.abs(p - up) <= Math.abs(p - corner) ? up : corner))(left + up - corner)
        : 0;
      lines[y * row + x] = (raw[y * (row + 1) + 1 + x]! + guess) & 0xff;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  const most = (1 << depth!) - 1;
  /** One value of a pixel, as a number from 0 to 255. Sixteen bits lose their lower half. */
  const value = (y: number, n: number, plain = false) => {
    if (depth === 16) return lines[y * row + n * 2]!;
    if (depth === 8) return lines[y * row + n]!;
    const bits = (lines[y * row + ((n * depth!) >> 3)]! >> (8 - depth! - ((n * depth!) & 7))) & most;
    return plain ? bits : Math.round((bits * 255) / most);
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const to = (y * width + x) * 4;
      if (kind === 3) {
        const entry = value(y, x, true);
        if (!palette || entry * 3 + 2 >= palette.length) return undefined;
        rgba.set([palette[entry * 3]!, palette[entry * 3 + 1]!, palette[entry * 3 + 2]!, clear && entry < clear.length ? clear[entry]! : 255], to);
      } else if (kind === 0 || kind === 4) {
        const grey = value(y, x * values);
        rgba.set([grey, grey, grey, kind === 4 ? value(y, x * values + 1) : 255], to);
      } else {
        rgba.set([value(y, x * values), value(y, x * values + 1), value(y, x * values + 2), kind === 6 ? value(y, x * values + 3) : 255], to);
      }
    }
  }
  return { width, height, rgba };
}
