import { gzipSync } from 'node:zlib';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { LogLine } from '../src/shared/types';
import { describe as describeMod } from '../src/main/core/content';
import { neoForgePrefix } from '../src/main/core/loaders';
import { LogReader } from '../src/main/core/logs';
import { readIndex } from '../src/main/core/modpack';
import { buildSearch, sceneFor } from '../src/main/core/modrinth';
import { parseNbt } from '../src/main/core/nbt';
import { writeZip } from '../src/main/core/zip';

it('reads NBT, zipped or not, and rejects damaged data', () => {
  const name = (s: string) => Buffer.concat([Buffer.from([0, s.length]), Buffer.from(s)]);
  const raw = Buffer.concat([
    Buffer.from([10]), name(''), Buffer.from([10]), name('Data'), Buffer.from([8]), name('LevelName'), name('Home'),
    Buffer.from([3]), name('GameType'), Buffer.from([0, 0, 0, 1]), Buffer.from([9]), name('list'), Buffer.from([1, 0, 0, 0, 2, 5, 6]), Buffer.from([0, 0]),
  ]);
  expect(parseNbt(gzipSync(raw))).toEqual({ Data: { LevelName: 'Home', GameType: 1, list: [5, 6] } });
  expect(() => parseNbt(raw.subarray(0, 30))).toThrow();
});

describe('game log', () => {
  const read = (chunks: string[]) => {
    const lines: LogLine[] = [];
    const reader = new LogReader((l) => lines.push(l));
    chunks.forEach((c) => reader.write(c));
    reader.end();
    return lines;
  };
  it('reads XML events, even when cut in half, next to plain lines', () => {
    const lines = read([
      'plain\n<log4j:Event logger="a" timestamp="0" level="WA', 'RN" thread="main">\n<log4j:Message><![CDATA[Look <out>]]></log4j:Message>\n',
      '<log4j:Throwable><![CDATA[java.lang.Error: x\n\tat a.b(C.java:1)]]></log4j:Throwable>\n</log4j:Event>\nlast',
    ]);
    expect(lines.map((l) => `${l.level} ${l.text}`)).toEqual(['INFO plain', 'WARN Look <out>', 'WARN java.lang.Error: x', 'WARN \tat a.b(C.java:1)', 'INFO last']);
  });
  it('keeps a stack trace with its error', () => {
    const lines = read(['[19:02:40] [main/ERROR]: Broken\njava.io.IOException: no\n\tat a.b(C.java:1)\n[19:02:41] [main/INFO] [minecraft/X]: Fine\n']);
    expect(lines.map((l) => l.level)).toEqual(['ERROR', 'ERROR', 'ERROR', 'INFO']);
    expect(lines[3]).toEqual({ time: '19:02:41', level: 'INFO', text: 'Fine' });
  });
});

it('maps Minecraft versions to NeoForge builds', () => {
  expect(neoForgePrefix('1.21.1')).toBe('21.1.');
  expect(neoForgePrefix('1.21')).toBe('21.0.');
  expect(neoForgePrefix('26.1')).toBe('26.1.0.');
  expect(neoForgePrefix('26.4.1')).toBe('26.4.1.');
  expect(neoForgePrefix('26w51a')).toBeUndefined();
});

describe('modpacks', () => {
  const file = (url: string, extra = {}) => ({ path: 'mods/a.jar', hashes: { sha1: '', sha512: '' }, downloads: [url], fileSize: 1, ...extra });
  const index = (files: ReturnType<typeof file>[], dependencies: Record<string, string> = { minecraft: '1.21.11', 'fabric-loader': '0.20.1' }) =>
    ({ formatVersion: 1, game: 'minecraft', versionId: '1', name: 'Pack', files, dependencies });

  it('reads the version and loader and leaves server files out', () => {
    const pack = readIndex(index([file('https://cdn.modrinth.com/a'), file('https://cdn.modrinth.com/b', { env: { client: 'unsupported', server: 'required' } })]));
    expect(pack).toMatchObject({ mc: '1.21.11', loader: 'fabric', loaderVersion: '0.20.1' });
    expect(pack.files).toHaveLength(1);
  });
  it('refuses other download sites and unknown loaders', () => {
    expect(() => readIndex(index([file('https://evil.example/a')]))).toThrow('may not download');
    expect(() => readIndex(index([file('http://cdn.modrinth.com/a')]))).toThrow('may not download');
    expect(() => readIndex(index([], { minecraft: '1.21', 'quilt-loader': '1' }))).toThrow('Quilt');
  });
});

it('knows the level of lines that libraries write past the log', () => {
  const lines: LogLine[] = [];
  const reader = new LogReader((l) => lines.push(l));
  reader.write([
    '[18:51:22] [Render thread/INFO]: Found unifont_jp_patch-17.0.01.hex, loading',
    '[mvk-warn] VK_ERROR_FEATURE_NOT_PRESENT: Metal does not support disabling primitive restart.',
    '[mvk-info] MoltenVK version 1.4.1',
    'WARNING: A restricted method in java.lang.System has been called',
    'Note: nothing to see here',
    '[18:51:23] [Render thread/WARN]: Signaling authentication rejected',
    'java.util.concurrent.CompletionException: MinecraftClientHttpException[status=401]',
  ].join('\n') + '\n');
  expect(lines.map((l) => l.level)).toEqual(['INFO', 'WARN', 'INFO', 'WARN', 'INFO', 'WARN', 'WARN']);
});

it('reads mod details from every loader\'s format', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xl-'));
  const make = async (name: string, entries: Record<string, string>) => {
    await writeZip(join(dir, name), Object.entries(entries).map(([n, d]) => ({ name: n, data: () => Buffer.from(d) })));
    return describeMod(join(dir, name));
  };
  expect(await make('a.jar', { 'fabric.mod.json': '{"id":"a","name":"Alpha","version":"1.0","description":"Two\nlines"}' })).toEqual({ name: 'Alpha', version: '1.0', about: 'Two lines' });
  expect(await make('b.jar', {
    'META-INF/mods.toml': 'modLoader="javafml"\n[[mods]]\nmodId="b"\nversion="${file.jarVersion}"\ndisplayName="Beta"\ndescription=\'\'\'\nLong\ntext\'\'\'',
    'META-INF/MANIFEST.MF': 'Implementation-Version: 2.5\n',
  })).toEqual({ name: 'Beta', version: '2.5', about: 'Long text' });
  expect(await make('c.jar', { 'mcmod.info': '[{"modid":"c","name":"Gamma","version":"3","description":"Old"}]' })).toEqual({ name: 'Gamma', version: '3', about: 'Old' });
  expect(await make('plain-1.2.jar', { x: '' })).toEqual({ name: 'plain-1.2', version: '', about: '' });
});

it('builds Modrinth searches and picks fitting art', () => {
  const query = new URLSearchParams(buildSearch({ type: 'mod', text: ' so ', categories: ['magic', 'food'], loader: 'fabric', mc: '1.21', sort: 'downloads', offset: 20 }).split('?')[1]);
  expect(JSON.parse(query.get('facets')!)).toEqual([['project_type:mod'], ['versions:1.21'], ['categories:fabric'], ['categories:magic', 'categories:food']]);
  expect(query.get('query')).toBe('so');
  expect(sceneFor('Petalfall', 'Slow building in cherry groves')).toBe('cherry');
  expect(sceneFor('Quiet Dragon')).toBe('end');
  expect(sceneFor('Zzyzx')).toBe(sceneFor('Zzyzx'));
});
