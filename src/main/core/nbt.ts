import { gunzipSync, inflateSync } from 'node:zlib';

export type Nbt = string | number | bigint | Buffer | Nbt[] | { [key: string]: Nbt };
export type NbtMap = { [key: string]: Nbt };

/** Reads Minecraft's binary tag format, as used by level.dat and servers.dat. A whole number too big to be exact otherwise, such as a seed, is a bigint. */
export function parseNbt(input: Buffer): NbtMap {
  const data = input[0] === 0x1f ? gunzipSync(input) : input[0] === 0x78 ? inflateSync(input) : input;
  let at = 0;
  const take = (n: number) => {
    if (n < 0 || at + n > data.length) throw new Error('Damaged NBT data');
    at += n;
    return at - n;
  };
  const text = () => {
    const length = data.readUInt16BE(take(2));
    const start = take(length);
    return data.toString('utf8', start, start + length);
  };
  const bytes = (n: number) => {
    const start = take(n);
    return data.subarray(start, start + n);
  };
  const value = (type: number, depth: number): Nbt => {
    if (depth > 512) throw new Error('Damaged NBT data');
    switch (type) {
      case 1: return data.readInt8(take(1));
      case 2: return data.readInt16BE(take(2));
      case 3: return data.readInt32BE(take(4));
      case 4: {
        const long = data.readBigInt64BE(take(8));
        return Number.isSafeInteger(Number(long)) ? Number(long) : long;
      }
      case 5: return data.readFloatBE(take(4));
      case 6: return data.readDoubleBE(take(8));
      case 7: return bytes(data.readInt32BE(take(4)));
      case 8: return text();
      case 9: {
        const inner = data.readUInt8(take(1));
        const length = data.readInt32BE(take(4));
        const list: Nbt[] = [];
        if (inner !== 0) for (let i = 0; i < length; i++) list.push(value(inner, depth + 1));
        return list;
      }
      case 10: {
        const map: NbtMap = {};
        for (;;) {
          const tag = data.readUInt8(take(1));
          if (tag === 0) return map;
          const name = text();
          map[name] = value(tag, depth + 1);
        }
      }
      case 11: return bytes(data.readInt32BE(take(4)) * 4);
      case 12: return bytes(data.readInt32BE(take(4)) * 8);
      default: throw new Error(`Unknown NBT tag ${type}`);
    }
  };
  if (data.readUInt8(take(1)) !== 10) throw new Error('Not an NBT file');
  text();
  return value(10, 0) as NbtMap;
}

export const asMap = (value: Nbt | undefined): NbtMap =>
  value && typeof value === 'object' && !Array.isArray(value) && !Buffer.isBuffer(value) ? value : {};
