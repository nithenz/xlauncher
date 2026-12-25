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

/** How many values a pixel is made of, for each way a PNG can write its colors. */
const VALUES: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/**
 * Reads a PNG into its pixels. It reads what textures are: any colors a PNG can have, eight or
 * sixteen bits each or a palette, not interlaced. Nothing, when the file isn't one of those.
 */
export function decodePng(data: Buffer): Picture | undefined {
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
