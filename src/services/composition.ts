import sharp, { type OverlayOptions } from 'sharp';
import type { Anchors } from '@sudobility/characterbuilder_types';
const white = '#ffffff';
export async function normalizeImage(input: Buffer, limit = 4096) {
  return sharp(input, { limitInputPixels: 64000000 })
    .rotate()
    .flatten({ background: white })
    .resize(limit, limit, { fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer();
}
export const imageUri = (buf: Buffer) =>
  'data:image/png;base64,' + buf.toString('base64');
export async function contactSheet(
  images: Buffer[],
  columns: number,
  cellWidth: number,
  cellHeight: number
) {
  const tiles: OverlayOptions[] = [];
  for (const [i, image] of images.entries()) {
    const input = await sharp(image)
      .resize(cellWidth, cellHeight, { fit: 'contain', background: white })
      .png()
      .toBuffer();
    tiles.push({
      input,
      left: (i % columns) * cellWidth,
      top: Math.floor(i / columns) * cellHeight,
    });
  }
  return sharp({
    create: {
      width: columns * cellWidth,
      height: Math.ceil(images.length / columns) * cellHeight,
      channels: 3,
      background: white,
    },
  })
    .composite(tiles)
    .png()
    .toBuffer();
}
// Find the foreground bounds on the prescribed seamless white background.
// Hair and hats can extend above the crown, so expose both anchors for correction.
export async function estimateAnchors(buf: Buffer): Promise<Anchors> {
  const {
    data,
    info: { width, height },
  } = await sharp(buf)
    .flatten({ background: white })
    .resize(400, 800, { fit: 'inside' })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let top = height,
    bottom = 0;
  for (let y = 0; y < height; y++) {
    let count = 0;
    for (let x = 0; x < width; x++) if (data[y * width + x]! < 232) count++;
    if (count >= Math.max(2, width * 0.01)) {
      top = Math.min(y, top);
      bottom = y + 1;
    }
  }
  if (bottom - top < height * 0.05)
    throw Error('No clear silhouette. Retry the front view on white.');
  return { crown: top / height, floor: bottom / height };
}
export interface Subject {
  height: number;
  width: number;
  pixels: number;
  anchors: Anchors;
}
export function placement(subjects: Subject[], width: number) {
  const gap = (width * 0.02) / (1 + subjects.length);
  const sizes = subjects.map(
    ({ height, width: w, pixels, anchors: { crown, floor } }) => {
      const h = height / (floor - crown);
      return {
        h,
        w: (h * w) / pixels,
        above: h * floor,
        below: h * (1 - floor),
      };
    }
  );
  const above = Math.max(...sizes.map((s) => s.above)),
    below = Math.max(...sizes.map((s) => s.below));
  const scale = Math.min(
    (width - gap * (sizes.length + 1)) / sizes.reduce((a, b) => a + b.w, 0),
    (width * 0.96) / (above + below)
  );
  const height = Math.ceil(scale * (above + below) + width * 0.04);
  const baseline = Math.round(above * scale + width * 0.02);
  let x =
    (width -
      sizes.reduce((a, b) => a + b.w * scale, 0) -
      gap * (sizes.length - 1)) /
    2;
  const tiles = sizes.map((s) => {
    const t = {
      left: Math.round(x),
      top: baseline - Math.round(s.above * scale),
      height: Math.max(1, Math.round(s.h * scale)),
    };
    x += s.w * scale + gap;
    return t;
  });
  return { height, baseline, scale, tiles };
}
export async function lineup(
  inputs: { image: Buffer; anchors: Anchors; height: number }[],
  width: number
) {
  const subjects = await Promise.all(
    inputs.map(async (s) => {
      const m = await sharp(s.image).metadata();
      return { ...s, width: m.width!, pixels: m.height! };
    })
  );
  const { height, tiles } = placement(subjects, width);
  const overlays: OverlayOptions[] = [];
  for (const [i, s] of subjects.entries()) {
    const { left, top, height: h } = tiles[i]!;
    const input = await sharp(s.image)
      .resize({ height: h })
      .flatten({ background: white })
      .png()
      .toBuffer();
    overlays.push({ input, left, top });
  }
  return sharp({ create: { width, height, channels: 3, background: white } })
    .composite(overlays)
    .png()
    .toBuffer();
}
