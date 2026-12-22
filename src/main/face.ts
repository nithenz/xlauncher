import { nativeImage } from 'electron';

const SIZE = 8;
const SCALE = 8;

/** Cuts the face out of a skin, lays the hat layer over it and enlarges the pixels. */
export async function drawFace(skinUrl: string): Promise<string | undefined> {
  const response = await fetch(skinUrl, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) return undefined;
  const skin = nativeImage.createFromBuffer(Buffer.from(await response.arrayBuffer()));
  const { width } = skin.getSize();
  if (width !== 64) return undefined;
  const pixels = skin.toBitmap();
  const out = Buffer.alloc((SIZE * SCALE) ** 2 * 4);
  for (let y = 0; y < SIZE * SCALE; y++) {
    for (let x = 0; x < SIZE * SCALE; x++) {
      const px = Math.floor(x / SCALE);
      const py = Math.floor(y / SCALE);
      const face = ((8 + py) * width + 8 + px) * 4;
      const hat = ((8 + py) * width + 40 + px) * 4;
      pixels.copy(out, (y * SIZE * SCALE + x) * 4, pixels[hat + 3]! > 127 ? hat : face, (pixels[hat + 3]! > 127 ? hat : face) + 4);
    }
  }
  return nativeImage.createFromBitmap(out, { width: SIZE * SCALE, height: SIZE * SCALE }).toDataURL();
}

const GLYPH = ['X...X', '.X.X.', '..X..', '.X.X.', 'X...X'];

/** The five by five X from the title bar, drawn in code so it needs no image file. */
export function glyphIcon(points: number, dark: boolean) {
  const image = nativeImage.createEmpty();
  for (const scaleFactor of [1, 2]) {
    const size = points * scaleFactor;
    const cell = Math.floor((size * 0.84) / 5);
    const offset = Math.floor((size - cell * 5) / 2);
    const buffer = Buffer.alloc(size * size * 4);
    for (let y = 0; y < cell * 5; y++) {
      for (let x = 0; x < cell * 5; x++) {
        if (GLYPH[Math.floor(y / cell)]![Math.floor(x / cell)] !== 'X') continue;
        const at = ((y + offset) * size + x + offset) * 4;
        buffer.fill(dark ? 255 : 0, at, at + 3);
        buffer[at + 3] = 255;
      }
    }
    image.addRepresentation({ scaleFactor, width: size, height: size, buffer });
  }
  return image;
}
