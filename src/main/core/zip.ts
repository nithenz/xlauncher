import { createWriteStream } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { crc32, deflateRawSync } from 'node:zlib';
import yauzl, { type Entry, type ZipFile } from 'yauzl';

export interface Archive {
  names: string[];
  has(name: string): boolean;
  read(name: string): Promise<Buffer>;
  extract(name: string, to: string): Promise<void>;
  close(): void;
}

/** Opens a zip or jar, from disk or one that was read from another zip, and reads its table of contents. */
export async function openZip(from: string | Buffer): Promise<Archive> {
  const zip = await new Promise<ZipFile>((resolve, reject) => {
    const opened = (error: Error | null, file?: ZipFile) => (error ? reject(error) : resolve(file!));
    const options = { lazyEntries: true, autoClose: false };
    if (typeof from === 'string') yauzl.open(from, options, opened);
    else yauzl.fromBuffer(from, options, opened);
  });
  const entries = new Map<string, Entry>();
  try {
    await new Promise<void>((resolve, reject) => {
      zip.on('entry', (entry: Entry) => {
        if (!entry.fileName.endsWith('/')) entries.set(entry.fileName, entry);
        zip.readEntry();
      });
      zip.on('end', resolve);
      zip.on('error', reject);
      zip.readEntry();
    });
  } catch (error) {
    zip.close();
    throw error;
  }
  const stream = (name: string) =>
    new Promise<NodeJS.ReadableStream>((resolve, reject) => {
      const entry = entries.get(name);
      if (!entry) return reject(new Error(`${name} is missing from the archive`));
      zip.openReadStream(entry, (error, s) => (error ? reject(error) : resolve(s!)));
    });
  return {
    names: [...entries.keys()],
    has: (name) => entries.has(name),
    async read(name) {
      const chunks: Buffer[] = [];
      for await (const chunk of await stream(name)) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks);
    },
    async extract(name, to) {
      await mkdir(dirname(to), { recursive: true });
      await pipeline(await stream(name), createWriteStream(to));
    },
    close: () => zip.close(),
  };
}

/** Writes a plain zip. Meant for modpack files, which stay far below the 4 GB limit of the format. */
export async function writeZip(
  path: string,
  entries: { name: string; data: () => Promise<Buffer> | Buffer }[],
): Promise<void> {
  const file = await open(path, 'w');
  const directory: Buffer[] = [];
  let offset = 0;
  try {
    for (const entry of entries) {
      const data = await entry.data();
      const packed = deflateRawSync(data);
      const name = Buffer.from(entry.name, 'utf8');
      const fields = Buffer.alloc(26);
      fields.writeUInt16LE(20, 0);
      fields.writeUInt16LE(0x0800, 2);
      fields.writeUInt16LE(8, 4);
      fields.writeUInt16LE(0x21, 8);
      fields.writeUInt32LE(crc32(data), 10);
      fields.writeUInt32LE(packed.length, 14);
      fields.writeUInt32LE(data.length, 18);
      fields.writeUInt16LE(name.length, 22);
      const head = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), fields, name]);
      if (offset + head.length + packed.length > 0xffffffff) throw new Error('This is too large for one modpack file.');
      const tail = Buffer.alloc(14);
      tail.writeUInt32LE(offset, 10);
      directory.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), fields, tail, name]));
      await file.write(head);
      await file.write(packed);
      offset += head.length + packed.length;
    }
    const table = Buffer.concat(directory);
    const end = Buffer.alloc(22);
    end.write('PK\x05\x06', 0, 'latin1');
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(table.length, 12);
    end.writeUInt32LE(offset, 16);
    await file.write(table);
    await file.write(end);
  } finally {
    await file.close();
  }
}
