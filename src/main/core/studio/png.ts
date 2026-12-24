import { crc32, deflateSync } from 'node:zlib';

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
