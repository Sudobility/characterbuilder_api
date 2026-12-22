import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import type { HairStyle, Sex } from '@sudobility/characterbuilder_types';

async function toImageReference(bytes: Uint8Array): Promise<string | undefined> {
  try {
    const image = await sharp(bytes, { limitInputPixels: 1_000_000 })
      .autoOrient()
      .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
      .grayscale()
      .jpeg({ quality: 90 })
      .toBuffer();
    return 'data:image/jpeg;base64,' + image.toString('base64');
  } catch {
    return undefined;
  }
}

export async function hairstyleGuide(
  style: HairStyle,
  sex: Sex | undefined,
  supplied: string | undefined
): Promise<string | undefined> {
  const encoded = supplied?.match(/^data:image\/(?:webp|jpeg|png);base64,([\w+/=]+)$/)?.[1];
  if (encoded) {
    const guide = await toImageReference(Buffer.from(encoded, 'base64'));
    if (guide) return guide;
  }

  // Older clients do not send the tile bytes. Reuse the source tiles when the
  // UI repository is available alongside the API.
  const files = sex === 'female' || sex === 'male'
    ? [`${style}-${sex}.webp`, `${style}.webp`]
    : [`${style}.webp`];
  for (const file of files) {
    try {
      const path = new URL(`../../../characterbuilder_ui/assets/hairstyles/${file}`, import.meta.url);
      const guide = await toImageReference(await readFile(path));
      if (guide) return guide;
    } catch {
      // A gender-specific tile or the sibling checkout may be absent.
    }
  }
  return undefined;
}
