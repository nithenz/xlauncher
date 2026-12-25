import { crc32, deflateSync, inflateSync } from 'node:zlib';

/**
 * Writes PNG pictures, which is how the AI in Studio draws a mod's textures: it names a color for
 * every pixel, and this turns that into the file the game reads.
 */

export interface Picture {
  width: number;
  height: number;
  /** Four bytes for each pixel, row after row: red, green, blue and how solid it is. */
  rgba: Uint8Array;
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

export function encodePng({ width, height, rgba }: Picture): Buffer {
  if (rgba.length !== width * height * 4) throw new Error('The picture has the wrong number of pixels.');
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  // Eight bits for each of red, green, blue and alpha, nothing interlaced.
  header.set([8, 6, 0, 0, 0], 8);
  // Every row starts with a byte that says how it is filtered. These aren't.
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) rows.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The same picture with every pixel as a square of several, so that a small texture can be looked at. */
export function enlarge({ width, height, rgba }: Picture, times: number): Picture {
  const out = new Uint8Array(width * times * height * times * 4);
  for (let y = 0; y < height * times; y++) {
    for (let x = 0; x < width * times; x++) {
      const from = (Math.floor(y / times) * width + Math.floor(x / times)) * 4;
      out.set(rgba.subarray(from, from + 4), (y * width * times + x) * 4);
    }
  }
  return { width: width * times, height: height * times, rgba: out };
}

/** Reads a color as it is written on the web: #rgb, #rrggbb or #rrggbbaa. Nothing, when it isn't one. */
export function color(text: string): [number, number, number, number] | undefined {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text.trim())?.[1];
  if (!hex) return undefined;
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
  const part = (at: number) => parseInt(full.slice(at, at + 2), 16);
  return [part(0), part(2), part(4), full.length === 8 ? part(6) : 255];
}

/** The size of a PNG, read from its first bytes. Nothing, when it isn't one. */
export function pngSize(data: Buffer): { width: number; height: number } | undefined {
  if (data.length < 24 || data.readUInt32BE(0) !== 0x89504e47 || data.toString('latin1', 12, 16) !== 'IHDR') return undefined;
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

/** How many values a pixel has in each of the ways a PNG can keep its colors. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** The most pixels on a side that are read. Textures are far smaller. */
const READ_SIDE = 1024;

/**
 * Reads a PNG into its pixels, whichever way it keeps them: grey, color or a palette, with 1 to 16 bits
 * each. Nothing, when it isn't a PNG that can be read: a broken one, a very big one, or an interlaced
 * one, which no texture is.
 */
export function decodePng(data: Buffer): Picture | undefined {
  try {
    const size = pngSize(data);
    if (!size || !size.width || !size.height || size.width > READ_SIDE || size.height > READ_SIDE) return undefined;
    const { width, height } = size;
    const [depth, kind, , , interlace] = data.subarray(24, 29);
    const channels = CHANNELS[kind!];
    if (!channels || interlace || ![1, 2, 4, 8, 16].includes(depth!) || (depth! < 8 && kind !== 0 && kind !== 3) || (depth === 16 && kind === 3)) return undefined;
    let palette: Buffer | undefined;
    let clear: Buffer | undefined;
    const packed: Buffer[] = [];
    for (let at = 8; at + 8 <= data.length;) {
      const length = data.readUInt32BE(at);
      const type = data.toString('latin1', at + 4, at + 8);
      const body = data.subarray(at + 8, at + 8 + length);
      if (type === 'PLTE') palette = body;
      else if (type === 'tRNS') clear = body;
      else if (type === 'IDAT') packed.push(body);
      else if (type === 'IEND') break;
      at += length + 12;
    }
    if (kind === 3 && !palette) return undefined;
    const rowBytes = Math.ceil((width * channels * depth!) / 8);
    const step = Math.max(1, (channels * depth!) / 8);
    const raw = inflateSync(Buffer.concat(packed));
    if (raw.length < (rowBytes + 1) * height) return undefined;
    const rgba = new Uint8Array(width * height * 4);
    let before = Buffer.alloc(rowBytes);
    for (let y = 0; y < height; y++) {
      const filter = raw[y * (rowBytes + 1)]!;
      const row = Buffer.from(raw.subarray(y * (rowBytes + 1) + 1, (y + 1) * (rowBytes + 1)));
      for (let i = 0; i < rowBytes; i++) {
        const left = i >= step ? row[i - step]! : 0;
        const up = before[i]!;
        const corner = i >= step ? before[i - step]! : 0;
        let add = 0;
        if (filter === 1) add = left;
        else if (filter === 2) add = up;
        else if (filter === 3) add = (left + up) >> 1;
        else if (filter === 4) {
          const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
          add = a <= b && a <= c ? left : b <= c ? up : corner;
        } else if (filter !== 0) return undefined;
        row[i] = (row[i]! + add) & 255;
      }
      before = row;
      /** The value at a place in the row, as the file has it. */
      const value = (n: number) => {
        if (depth === 16) return row.readUInt16BE(n * 2);
        if (depth === 8) return row[n]!;
        return (row[(n * depth!) >> 3]! >> (8 - depth! - ((n * depth!) & 7))) & ((1 << depth!) - 1);
      };
      /** The same as one of 256 shades. */
      const shade = (v: number) => (depth === 16 ? v >> 8 : depth === 8 ? v : Math.round((v * 255) / ((1 << depth!) - 1)));
      for (let x = 0; x < width; x++) {
        const out = (y * width + x) * 4;
        if (kind === 3) {
          const index = value(x);
          if (index * 3 + 2 >= palette!.length) return undefined;
          rgba.set([palette![index * 3]!, palette![index * 3 + 1]!, palette![index * 3 + 2]!, clear && index < clear.length ? clear[index]! : 255], out);
        } else if (kind === 0 || kind === 4) {
          const grey = value(x * channels);
          const solid = kind === 4 ? shade(value(x * 2 + 1)) : clear && clear.length >= 2 && clear.readUInt16BE(0) === grey ? 0 : 255;
          rgba.set([shade(grey), shade(grey), shade(grey), solid], out);
        } else {
          const [r, g, b] = [value(x * channels), value(x * channels + 1), value(x * channels + 2)];
          const keyed = !!clear && clear.length >= 6 && clear.readUInt16BE(0) === r && clear.readUInt16BE(2) === g && clear.readUInt16BE(4) === b;
          rgba.set([shade(r), shade(g), shade(b), kind === 6 ? shade(value(x * 4 + 3)) : keyed ? 0 : 255], out);
        }
      }
    }
    return { width, height, rgba };
  } catch {
    return undefined;
  }
}
