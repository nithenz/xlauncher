import type { Scene } from '@shared/types';

/** The worlds that only a theme of the library shows. An instance can't have them. */
export type Backdrop = 'endcity' | 'endisles' | 'fortress' | 'warped';

/** A world, or the plain gray block that stands in until it is known which one to show. */
export type Picture = Scene | Backdrop | 'blank';

type Voxel = [x: number, y: number, z: number, material: number];

/**
 * Every world is a 16 x 16 voxel chunk. Cubes land on a triangular lattice, so the nearest cube
 * per triangle wins and each material becomes a single path. Ported from the design canvas.
 */
function draw(scene: Picture): string {
  const N = 16;
  const vox = new Map<number, Voxel>();
  const key = (x: number, y: number, z: number) => (x + 32) * 16384 + (y + 32) * 128 + (z + 32);
  const set = (x: number, y: number, z: number, m: number) => void vox.set(key(x, y, z), [x, y, z, m]);
  const has = (x: number, y: number, z: number) => vox.has(key(x, y, z));
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, m: number) => {
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) set(x, y, z, m);
  };
  const rnd = (x: number, y: number, s: number) => { const v = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453; return v - Math.floor(v); };
  const noise = (x: number, y: number, s: number, k: number) => {
    const X = x / k, Y = y / k, i = Math.floor(X), j = Math.floor(Y);
    const f = (t: number) => t * t * (3 - 2 * t), a = f(X - i), b = f(Y - j);
    return (rnd(i, j, s) * (1 - a) + rnd(i + 1, j, s) * a) * (1 - b) + (rnd(i, j + 1, s) * (1 - a) + rnd(i + 1, j + 1, s) * a) * b;
  };
  const top: Record<string, number> = {};
  const land = (hf: (x: number, y: number) => number, a: number, b: number, c: number, ore: number | null) => {
    for (let x = 0; x < N; x++) for (let y = 0; y < N; y++) {
      const h = hf(x, y); top[x + ',' + y] = h;
      for (let z = Math.floor(rnd(x, y, 9) * 2.4); z <= h; z++) {
        set(x, y, z, z === h ? a : z > h - 3 ? b : (ore != null && rnd(x + z * 3, y - z, 4) > 0.93) ? ore : c);
      }
    }
  };
  const pool = (level: number, m: number) => {
    for (let x = 0; x < N; x++) for (let y = 0; y < N; y++) for (let z = top[x + ',' + y]! + 1; z <= level; z++) set(x, y, z, m);
  };
  const at = (x: number, y: number) => top[x + ',' + y]! + 1;
  const tree = (x: number, y: number, h: number, t: number, l: number) => {
    const z = at(x, y);
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) {
      if (Math.abs(i) + Math.abs(j) < 4) { set(x + i, y + j, z + h - 2, l); set(x + i, y + j, z + h - 1, l); }
      if (Math.abs(i) + Math.abs(j) < 2) { set(x + i, y + j, z + h, l); set(x + i, y + j, z + h + 1, l); }
    }
    box(x, y, z, x, y, z + h - 1, t);
  };
  const spruce = (x: number, y: number, h: number, t: number, l: number, cap: number) => {
    const z = at(x, y);
    box(x, y, z, x, y, z + h, t);
    for (let k = 2; k <= h + 1; k++) {
      const r = k > h ? 0 : (h - k) % 2 ? 2 : 1;
      for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) if (Math.abs(i) + Math.abs(j) <= r) set(x + i, y + j, z + k, l);
    }
    set(x, y, z + h + 2, cap);
  };
  /** A piece of land that floats, thickest in the middle. */
  const isle = (cx: number, cy: number, r: number, z0: number, d: number) => {
    for (let x = -2; x < N + 3; x++) for (let y = -2; y < N + 3; y++) {
      const q = Math.hypot(x - cx, y - cy) + rnd(x, y, 6) * 1.3; if (q > r) continue;
      top[x + ',' + y] = z0;
      for (let k = 0; k <= Math.round((r - q) * d); k++) set(x, y, z0 - k, k === 0 ? 0 : k < 3 ? 1 : 2);
    }
  };
  const chorus = (x: number, y: number, h: number) => {
    const z = at(x, y); box(x, y, z, x, y, z + h, 5); box(x, y - 1, z + h - 1, x, y - 1, z + h + 1, 5); box(x + 1, y, z + 2, x + 1, y, z + 3, 5);
    set(x, y - 1, z + h + 2, 6); set(x + 1, y, z + 4, 6);
  };
  /** A mushroom with a flat cap. The red ones get white spots. */
  const cap = (x: number, y: number, h: number, r: number, m: number) => { const z = at(x, y); box(x, y, z, x, y, z + h, 4); for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) { if (Math.abs(i) === r && Math.abs(j) === r) continue; const e = Math.max(Math.abs(i), Math.abs(j)) === r; if (e) { set(x + i, y + j, z + h, m); set(x + i, y + j, z + h - 1, m); } else set(x + i, y + j, z + h + 1, m); if (m === 3 && rnd(i + x, j + y, 8) > 0.74) set(x + i, y + j, e ? z + h : z + h + 1, 7); } };
  let c: string[];
  if (scene === 'blank') {
    c = ['#a3a5a9', '#85878b', '#6d6f73'];
    land((x, y) => 12 + Math.floor(noise(x, y, 83, 5) * 2.6), 0, 1, 2, null);
  } else if (scene === 'mesa') {
    c = ['#cf6a3f', '#e2a562', '#9d4a33', '#ead2a4', '#6d3a2e', '#e0a83e', '#45484f', '#d6d9de'];
    land((x, y) => 4 + Math.floor(noise(x, y, 3, 5) * 2.4) + (x < 5 && y < 9 ? 4 : 0) + (x < 3 && y < 6 ? 3 : 0), 0, 1, 2, null);
    vox.forEach((v) => { if (v[3] !== 0) v[3] = [2, 1, 2, 0, 3, 1, 2, 0, 1, 3, 1][Math.max(0, v[2]) % 11]!; });
    box(7, 4, 5, 13, 10, 10, 4); box(6, 3, 11, 14, 11, 11, 5); box(7, 4, 12, 13, 10, 12, 5); box(8, 5, 13, 12, 9, 13, 5);
    box(14, 5, 7, 14, 6, 8, 5); box(14, 8, 7, 14, 9, 8, 5); box(8, 11, 7, 9, 11, 8, 5); box(11, 11, 5, 12, 11, 8, 6);
    box(8, 5, 14, 9, 6, 19, 6); box(8, 5, 20, 9, 6, 20, 5); set(7, 5, 22, 7); box(6, 4, 23, 7, 5, 23, 7); box(4, 3, 24, 6, 4, 25, 7);
  } else if (scene === 'sky') {
    c = ['#79b84e', '#8d6240', '#7d8085', '#4a9be0', '#64472b', '#4b8c3c', '#e5b640', '#dfe3e6'];
    isle(6.5, 6.5, 6.6, 11, 1.5); isle(14, 3, 2.8, 15, 1.4); isle(3, 15, 2.6, 7, 1.4);
    tree(5, 5, 6, 4, 5); box(9, 6, 12, 10, 6, 12, 6); box(7, 9, 11, 8, 10, 11, 3); box(8, 11, 4, 8, 11, 11, 3);
    tree(14, 3, 3, 4, 5); set(3, 15, 8, 7);
  } else if (scene === 'snow') {
    c = ['#f1f5f8', '#83705d', '#848b92', '#a5d2ec', '#523c28', '#2f6150', '#f4b846', '#75543a'];
    land((x, y) => 4 + Math.floor(noise(x, y, 12, 6) * 3) + Math.floor(Math.max(0, 7 - x * 0.9 - y * 0.55)), 0, 1, 2, null);
    for (let x = 9; x < 16; x++) for (let y = 11; y < 16; y++) if (x + y > 22) { for (let z = 5; z < 10; z++) vox.delete(key(x, y, z)); set(x, y, 4, 3); top[x + ',' + y] = 4; }
    spruce(2, 8, 8, 4, 5, 0); spruce(5, 3, 8, 4, 5, 0); spruce(3, 13, 6, 4, 5, 0); spruce(13, 2, 7, 4, 5, 0); spruce(7, 11, 6, 4, 5, 0);
    box(8, 5, 5, 12, 8, 8, 7); box(7, 4, 9, 13, 9, 9, 0); box(8, 5, 10, 12, 8, 10, 0); box(9, 6, 11, 11, 7, 11, 0);
    box(13, 6, 6, 13, 7, 7, 6); box(10, 9, 6, 10, 9, 7, 6); 
  } else if (scene === 'nether') {
    c = ['#a03338', '#74262b', '#47343c', '#ff8b2c', '#ffd56b', '#1f9c8c', '#2c2140', '#9a5be6'];
    land((x, y) => 4 + Math.floor(noise(x, y, 21, 5) * 4.6) + (x < 4 ? 3 : 0), 0, 1, 2, 3);
    pool(5, 3);
    box(4, 3, 7, 4, 9, 15, 6); for (let y = 4; y <= 8; y++) for (let z = 8; z <= 14; z++) set(4, y, z, 7);
    box(10, 2, at(10, 2), 10, 2, at(10, 2) + 4, 2); box(9, 1, at(10, 2) + 5, 11, 3, at(10, 2) + 6, 5); set(11, 2, at(10, 2) + 5, 4);
    box(13, 7, at(13, 7), 13, 7, at(13, 7) + 2, 2); box(12, 6, at(13, 7) + 3, 14, 8, at(13, 7) + 3, 5);
  } else if (scene === 'ocean') {
    c = ['#ead9a0', '#3a8bd0', '#2f74b8', '#f2f4f5', '#d8473f', '#58994a', '#f7c548', '#6b4a2d'];
    land((x, y) => Math.max(1, Math.round(9.4 - Math.hypot(x - 5, y - 5) * 0.95 + noise(x, y, 5, 3) * 1.6)), 0, 0, 0, null);
    pool(5, 1); vox.forEach((v) => { if (v[2] < 4 && (v[0] === 15 || v[1] === 15)) v[3] = 2; });
    for (let k = 0; k < 13; k++) { const r = k < 5 ? 2 : 1; box(5 - r, 5 - r, 9 + k, 5 + r, 5 + r, 9 + k, Math.floor(k / 3) % 2 ? 4 : 3); }
    box(3, 3, 22, 7, 7, 22, 7); box(4, 4, 23, 6, 6, 24, 6); box(4, 4, 25, 6, 6, 25, 4); set(5, 5, 26, 4);
    box(11, 11, 6, 14, 12, 6, 7); box(12, 11, 7, 12, 11, 11, 7); box(12, 12, 8, 12, 13, 10, 3); box(2, 9, at(2, 9), 3, 9, at(2, 9), 5); set(8, 3, at(8, 3), 5);
  } else if (scene === 'end') {
    c = ['#e6e6b4', '#cfcf98', '#b3b283', '#2d2440', '#e08bea', '#9a6fa0', '#f6f1ff', '#574a70'];
    land((x, y) => 4 + Math.floor(noise(x, y, 31, 6) * 3.4), 0, 1, 2, null);
    const pillar = (x: number, y: number, h: number) => { box(x, y, 4, x + 2, y + 2, h, 3); box(x + 1, y + 1, h + 1, x + 1, y + 1, h + 1, 7); set(x + 1, y + 1, h + 2, 4); set(x + 1, y + 1, h + 3, 6); };
    pillar(2, 2, 19); pillar(9, 1, 14); pillar(1, 10, 12);
    chorus(12, 9, 5); chorus(8, 13, 4); chorus(7, 7, 4);
  } else if (scene === 'desert') {
    c = ['#ecd899', '#d6bd7c', '#b99a5f', '#3f9bd8', '#4f9148', '#f3e6bd', '#7a5632', '#e27a3a'];
    land((x, y) => 4 + Math.floor(noise(x, y, 44, 6) * 2.6), 0, 1, 2, null);
    for (let k = 0; k < 6; k++) box(1 + k, 1 + k, 6 + k * 2, 11 - k, 11 - k, 7 + k * 2, k % 2 ? 1 : 5);
    box(12, 5, 5, 12, 7, 8, 2); box(12, 6, 5, 12, 6, 7, 6);
    for (let x = 11; x < 15; x++) for (let y = 12; y < 15; y++) { for (let z = 5; z < 9; z++) vox.delete(key(x, y, z)); set(x, y, 4, 3); }
    const cactus = (x: number, y: number, h: number) => { const z = at(x, y); box(x, y, z, x, y, z + h, 4); set(x + 1, y, z + h - 1, 4); };
    cactus(14, 2, 4); cactus(3, 14, 3); cactus(8, 14, 3);
  } else if (scene === 'retro') {
    c = ['#86cc52', '#96693f', '#8b8d8f', '#3b6fe0', '#6a4b2c', '#4c9a37', '#ffd24a', '#a9abad'];
    land((x, y) => 5 + Math.floor(noise(x, y, 52, 7) * 2), 0, 1, 2, 7);
    box(3, 3, 6, 8, 8, 15, 2); box(4, 4, 15, 7, 7, 15, 4);
    for (let i = 3; i <= 8; i++) if (i % 2) { set(i, 8, 16, 7); set(8, i, 16, 7); set(i, 3, 16, 7); set(3, i, 16, 7); }
    vox.forEach((v) => { if (v[3] === 2 && rnd(v[0] * 3 + v[1], v[2] * 5 - v[1], 2) > 0.72) v[3] = 7; });
    box(5, 8, 6, 6, 8, 8, 4); box(8, 5, 11, 8, 6, 12, 6); box(5, 8, 11, 6, 8, 12, 6);
    tree(13, 3, 5, 4, 5); tree(3, 13, 4, 4, 5); set(12, 11, at(12, 11), 6); set(10, 13, at(10, 13), 6);
  } else if (scene === 'cherry') {
    c = ['#8cbf5a', '#8c6241', '#83868b', '#4d9fe0', '#4a2f2c', '#f0a3c0', '#c8433f', '#f6d5e1'];
    land((x, y) => 4 + Math.floor(noise(x, y, 63, 6) * 3) + (x < 6 && y < 6 ? 2 : 0), 0, 1, 2, null);
    for (let x = 0; x < 16; x++) for (let y = 0; y < 16; y++) if (Math.abs(y - 11 - Math.sin(x / 2.6) * 1.6) < 1.3) { for (let z = 4; z < 12; z++) vox.delete(key(x, y, z)); set(x, y, 3, 3); top[x + ',' + y] = 3; }
    const blossom = (x: number, y: number, h: number) => { const z = at(x, y); box(x, y, z, x, y, z + h, 4); for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) for (let k = 0; k <= 3; k++) if (i * i + j * j + k * k * 2.6 < 11 + rnd(i, j + k, x) * 3) set(x + i, y + j, z + h + k, rnd(i + x, j + k * 3, 5) > 0.82 ? 7 : 5); };
    blossom(4, 4, 6); blossom(12, 3, 5); blossom(3, 14, 4);
    box(8, 8, 5, 8, 13, 5, 6); box(9, 8, 5, 9, 13, 5, 6); box(8, 8, 6, 8, 8, 9, 6); box(8, 13, 6, 8, 13, 9, 6); box(8, 7, 9, 8, 14, 9, 6);
    [[13, 8], [11, 14], [6, 9], [14, 14]].forEach(([x = 0, y = 0]) => set(x, y, at(x, y), 7));
  } else if (scene === 'mush') {
    c = ['#8d7a93', '#7d5a41', '#7b7e83', '#cf3f3a', '#efe6d6', '#a87850', '#3f86cf', '#f6f3ee'];
    land((x, y) => Math.max(2, Math.round(9 - Math.hypot(x - 7, y - 7) * 0.62 + noise(x, y, 71, 3) * 1.4)), 0, 1, 2, null);
    pool(4, 6);
    cap(5, 5, 8, 3, 3); cap(11, 4, 5, 2, 5); cap(4, 11, 4, 2, 3); cap(10, 10, 2, 1, 3); 
  } else if (scene === 'city') {
    c = ['#5c6169', '#3c4047', '#2a2d33', '#c9ced6', '#7f9fc4', '#ffd166', '#5b8f4a', '#e25c4a'];
    land(() => 3, 0, 1, 2, null);
    for (let k = 0; k < 16; k++) if (k % 3) { set(7, k, 3, 3); set(k, 11, 3, 3); }
    const tower = (x0: number, y0: number, x1: number, y1: number, h: number, m: number) => { box(x0, y0, 4, x1, y1, h, m); for (let z = 5; z < h; z += 2) { for (let y = y0; y <= y1; y++) if (rnd(y, z, x1) > 0.35) set(x1, y, z, 5); for (let x = x0; x <= x1; x++) if (rnd(x, z, y1 + 3) > 0.35) set(x, y1, z, 5); } };
    tower(1, 1, 5, 5, 23, 4); box(3, 3, 24, 3, 3, 28, 3); set(3, 3, 29, 7); tower(1, 7, 5, 9, 14, 3); tower(9, 1, 13, 4, 17, 3); tower(9, 6, 13, 9, 10, 4); tower(1, 13, 4, 15, 7, 4);
    box(9, 13, 4, 14, 15, 4, 6); box(10, 14, 5, 10, 14, 6, 6); box(13, 14, 5, 13, 14, 7, 6); box(7, 14, 4, 7, 15, 4, 7);
  } else if (scene === 'geode') {
    c = ['#6f7379', '#4a4d54', '#34363c', '#e9e6ef', '#a678e2', '#d3b2ff', '#5fae9c', '#7a4fc0'];
    land((x, y) => 11 + Math.floor(noise(x, y, 83, 5) * 2.6), 0, 1, 2, null);
    for (let x = 0; x < 16; x++) for (let y = 0; y < 16; y++) for (let z = 0; z < 16; z++) {
      const q = Math.hypot(x - 13, y - 13, (z - 9) * 1.05) + rnd(x + z, y, 3) * 0.6;
      if (q < 7.4) vox.delete(key(x, y, z)); else if (q < 8.3 && has(x, y, z)) set(x, y, z, rnd(x, y + z, 5) > 0.55 ? 4 : 7); else if (q < 9.2 && has(x, y, z)) set(x, y, z, 3);
    }
    [[6, 9, 5, 4], [9, 6, 5, 5], [8, 8, 3, 7], [11, 8, 2, 4], [8, 11, 2, 4], [11, 11, 1, 3]].forEach(([x = 0, y = 0, z = 0, h = 0]) => { box(x, y, z, x, y, z + h, 4); set(x, y, z + h, 5); set(x, y, z + h + 1, 5); });
    box(2, 2, 13, 2, 2, 15, 6); box(4, 1, 13, 4, 1, 14, 6); box(1, 5, 13, 1, 5, 14, 6);
  } else if (scene === 'jungle') {
    c = ['#5f9e3a', '#7d5a3a', '#74786f', '#3fa0c8', '#5a4024', '#2f7a2c', '#8f9a7c', '#e8b93c'];
    land((x, y) => 4 + Math.floor(noise(x, y, 91, 5) * 3), 0, 1, 2, null);
    for (let k = 0; k < 4; k++) box(4 + k, 4 + k, 6 + k * 3, 12 - k, 12 - k, 8 + k * 3, 6);
    box(12, 7, 6, 13, 9, 7, 2); box(11, 7, 9, 12, 9, 9, 2); box(10, 8, 12, 11, 8, 13, 4); box(7, 7, 18, 9, 9, 19, 6); set(8, 8, 20, 7);
    vox.forEach((v) => { if (v[3] === 6 && rnd(v[0] * 5 + v[2], v[1] * 3 - v[2], 7) > 0.8) v[3] = 5; });
    tree(2, 2, 13, 4, 5); tree(13, 2, 8, 4, 5); tree(2, 14, 6, 4, 5);
    box(8, 13, 4, 8, 13, 8, 3); box(8, 14, 4, 9, 15, 5, 3);
  } else if (scene === 'endcity') {
    c = ['#e6e6b4', '#cfcf98', '#b3b283', '#c79ccb', '#93649b', '#e667e0', '#f6f1ff', '#3b2c52'];
    isle(8, 8, 7.6, 5, 0.9);
    /** A room of a city: wider than the shaft below it, with a window on each side and a roof in two steps. */
    const room = (x0: number, y0: number, x1: number, y1: number, z: number, h: number) => {
      box(x0, y0, z, x1, y1, z, 4); box(x0, y0, z + 1, x1, y1, z + h, 3); box(x0, y0, z + h + 1, x1, y1, z + h + 1, 4); box(x0 + 1, y0 + 1, z + h + 2, x1 - 1, y1 - 1, z + h + 2, 4);
      for (let k = 2; k <= h - 1; k++) { box(x1, y0 + 2, z + k, x1, y1 - 2, z + k, 5); box(x0 + 2, y1, z + k, x1 - 2, y1, z + k, 5); }
    };
    box(3, 3, 6, 6, 6, 10, 4); room(2, 2, 7, 7, 11, 4); box(4, 4, 18, 5, 5, 22, 4); room(3, 3, 6, 6, 23, 3); box(4, 4, 29, 4, 4, 31, 6);
    box(11, 3, 6, 13, 5, 8, 4); room(10, 2, 14, 6, 9, 3); set(12, 4, 15, 6);
    box(8, 4, 11, 9, 4, 11, 4);
    [[12, 10], [9, 13], [13, 12], [4, 12], [3, 10]].forEach(([x = 0, y = 0]) => box(x, y, at(x, y), x, y, at(x, y) + 1, 6));
  } else if (scene === 'endisles') {
    c = ['#e6e6b4', '#cfcf98', '#b3b283', '#2d2440', '#e667e0', '#9a6fa0', '#f6f1ff', '#574a70'];
    isle(5.5, 5.5, 5.6, 10, 1.4); isle(13.5, 4, 2.9, 15, 1.3); isle(11.5, 12.5, 3.8, 5, 1.3); isle(2.5, 14, 2.4, 13, 1.2);
    chorus(5, 4, 7); chorus(8, 6, 4); chorus(3, 8, 3); chorus(12, 12, 5); chorus(10, 14, 3); chorus(14, 4, 3);
    // The way back: a block of the void, held in the rock nothing breaks.
    const g = at(2, 14) + 2; box(2, 14, g - 2, 2, 14, g - 1, 3); set(2, 14, g, 4); box(2, 14, g + 1, 2, 14, g + 2, 3); set(1, 14, g, 3); set(2, 13, g, 3);
  } else if (scene === 'fortress') {
    c = ['#a03338', '#74262b', '#47343c', '#ff8b2c', '#ffd56b', '#522833', '#381a23', '#6d3743'];
    // A lake of lava between two shores, the far one higher.
    land((x, y) => (y < 4 ? 9 : y > 12 ? 6 : 2) + Math.floor(noise(x, y, 27, 4) * 2.2), 0, 1, 2, 3);
    pool(5, 3);
    // A bridge from shore to shore, on two legs that stand in the lava.
    box(6, 0, 12, 9, 15, 12, 5);
    for (let y = 0; y < 16; y += 2) { set(6, y, 13, 6); set(9, y, 13, 6); }
    [6, 10].forEach((y) => { box(6, y, 1, 9, y, 10, 6); box(6, y - 1, 11, 9, y + 1, 11, 6); });
    // The tower on the far shore, with a light in it.
    box(5, 0, 13, 10, 3, 18, 7); box(5, 0, 19, 10, 3, 19, 5); [[5, 0], [10, 0], [5, 3], [10, 3], [7, 3], [8, 3]].forEach(([x = 0, y = 0]) => set(x, y, 20, 6));
    box(7, 3, 13, 8, 3, 15, 6); box(10, 1, 15, 10, 2, 16, 4);
    [[2, 14], [13, 13], [12, 2], [2, 2]].forEach(([x = 0, y = 0]) => set(x, y, at(x, y), 4));
  } else if (scene === 'warped') {
    c = ['#1a8f8a', '#74262b', '#47343c', '#ff8b2c', '#4b3566', '#18b79c', '#ffd56b', '#0f7482'];
    land((x, y) => 4 + Math.floor(noise(x, y, 57, 5) * 3.4) + (x < 5 && y < 5 ? 2 : 0), 0, 1, 2, 3);
    cap(4, 4, 9, 3, 5); cap(11, 3, 6, 2, 5); cap(4, 12, 5, 2, 5); cap(11, 10, 3, 1, 5);
    vox.forEach((v) => { if (v[3] === 5 && rnd(v[0] * 3 + v[2], v[1] - v[2] * 2, 6) > 0.7) v[3] = 7; });
    // The lights that grow under the caps.
    [[5, 4, 9], [4, 6, 9], [12, 3, 6], [4, 13, 5]].forEach(([x = 0, y = 0, h = 0]) => set(x, y, at(x - (x > 4 ? 1 : 0), y) + h - 2, 6));
    [[13, 9], [9, 13], [8, 8], [14, 14], [14, 6]].forEach(([x = 0, y = 0]) => set(x, y, at(x, y), 5));
  } else {
    c = ['#78b850', '#8c6241', '#7f8286', '#4395dd', '#61452a', '#43853a', '#f0c64c', '#ece7da'];
    land((x, y) => 4 + Math.floor(noise(x, y, 7, 6) * 4.2) + Math.floor(Math.max(0, 5 - x * 0.7 - y * 0.35)), 0, 1, 2, 7);
    for (let x = 9; x < 16; x++) for (let y = 9; y < 16; y++) if (Math.hypot(x - 14, y - 13) + rnd(x, y, 2) < 4.6) { for (let z = 4; z < 12; z++) vox.delete(key(x, y, z)); set(x, y, 4, 3); top[x + ',' + y] = 4; }
    const f = 6; box(7, 4, f, 12, 8, f + 3, 7); box(7, 4, f - 3, 12, 8, f - 1, 2);
    for (let k = 0; k < 4; k++) box(6, 3 + k, f + 4 + k, 13, 9 - k, f + 4 + k, 4);
    box(12, 5, f + 1, 12, 5, f + 2, 6); box(12, 7, f + 1, 12, 7, f + 2, 6); box(9, 8, f, 9, 8, f + 2, 4); box(11, 8, f + 1, 11, 8, f + 2, 6);
    tree(3, 3, 6, 4, 5); tree(3, 11, 5, 4, 5); tree(13, 2, 5, 4, 5);
    [[7, 11], [8, 13], [6, 14], [10, 10]].forEach(([x = 0, y = 0]) => set(x, y, at(x, y), 6));
  }
  const buf = new Map<number, [number, number, number, Voxel, number]>();
  const put = (col: number, m: number, f: number, v: Voxel, d: number) => { const k = (col + 200) * 1000 + (m + 400), o = buf.get(k); if (!o || o[4] < d) buf.set(k, [col, m, f, v, d]); };
  vox.forEach((v) => {
    const [x, y, z] = v, u = x - y, w = x + y - 2 * z, d = x + y + z;
    put(u, w - 1, 0, v, d); put(u - 1, w - 1, 0, v, d); put(u, w, 2, v, d); put(u, w + 1, 2, v, d); put(u - 1, w, 1, v, d); put(u - 1, w + 1, 1, v, d);
  });
  let u0 = 1e9, u1 = -1e9, w0 = 1e9, w1 = -1e9;
  buf.forEach(([a, m]) => { u0 = Math.min(u0, a); u1 = Math.max(u1, a + 1); w0 = Math.min(w0, m - 1); w1 = Math.max(w1, m + 1); });
  const s = Math.min(392 / ((u1 - u0) * 0.866), 392 / ((w1 - w0) * 0.5));
  const ox = 200 - ((u0 + u1) / 2) * 0.866 * s, oy = 200 - ((w0 + w1) / 4) * s;
  const p = (u: number, w: number) => (ox + u * 0.866 * s).toFixed(1) + ' ' + (oy + w * 0.5 * s).toFixed(1);
  const out: Record<string, string> = { m0: '', m1: '', m2: '', m3: '', m4: '', m5: '', m6: '', m7: '', light: '', dark: '', shadow: '', left: '', right: '' };
  buf.forEach(([a, m, f, v]) => {
    const even = (((m - a) % 2) + 2) % 2 === 0;
    const t = even ? 'M' + p(a + 1, m - 1) + 'L' + p(a + 1, m + 1) + 'L' + p(a, m) + 'Z' : 'M' + p(a, m - 1) + 'L' + p(a, m + 1) + 'L' + p(a + 1, m) + 'Z';
    out['m' + v[3]] += t;
    const r = rnd(v[0] + v[2] * 7, v[1] - v[2] * 3, 1);
    if (r > 0.74) out.light += t; else if (r < 0.24) out.dark += t;
    if (f === 1) out.left += t; else if (f === 2) out.right += t;
    else for (let k = 1; k < 14; k++) if (has(v[0] - k, v[1], v[2] + k)) { out.shadow += t; break; }
  });
  const material = (i: number) => `<path d="${out['m' + i]}" fill="${c[i]}" stroke="${c[i]}" stroke-width="0.7" stroke-linejoin="round"/>`;
  const shade = (name: string, fill: string, opacity: number) => `<path d="${out[name]}" fill="${fill}" fill-opacity="${opacity}"/>`;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="800" height="800">',
    ...c.map((_, i) => material(i)),
    shade('light', '#fff', 0.09), shade('dark', '#000', 0.08), shade('shadow', '#05060f', 0.3),
    shade('left', '#05060f', 0.24), shade('right', '#05060f', 0.48),
    '</svg>',
  ].join('');
}

/** The color each world lends to the interface: one that carries white text in the light theme, one that carries black text in the dark one. */
export const SCENE_COLORS: Record<Scene, [light: string, dark: string]> = {
  cherry: ['#b03a6a', '#f0a3c0'], meadow: ['#3a7414', '#8fcf62'], snow: ['#1f6f9c', '#a5d8f2'], mesa: ['#a84e12', '#f0984f'],
  sky: ['#1d6fb8', '#6db8f2'], ocean: ['#0d7390', '#4cc3de'], desert: ['#846100', '#ecd07a'], nether: ['#b8400a', '#ff8b2c'],
  end: ['#9a3bab', '#e08bea'], retro: ['#3557c9', '#86a5ff'], mush: ['#c0322c', '#f5807a'], city: ['#7d5f00', '#ffd166'],
  geode: ['#7440c4', '#b99af8'], jungle: ['#1d7a3c', '#5fcb7e'],
};
export const sceneColor = (scene: Scene) => `light-dark(${SCENE_COLORS[scene].join(', ')})`;

const drawn = new Map<Picture, string>();

/** An image address for a world. Each one is drawn once and then shared by every picture of it. */
export function chunkUrl(scene: Picture): string {
  let url = drawn.get(scene);
  if (!url) drawn.set(scene, (url = URL.createObjectURL(new Blob([draw(scene)], { type: 'image/svg+xml' }))));
  return url;
}
