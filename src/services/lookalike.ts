import sharp from 'sharp';
import { LOOKALIKE_PROFILES, type FaceSpec, type LookalikeLevel } from '@sudobility/characterbuilder_types';
import { HttpError } from '../lib/errors';

export async function resizeLookalikeReference(
  image: string,
  level: LookalikeLevel
): Promise<string> {
  const data = /^data:image\/[\w.+-]+;base64,([\w+/=]+)$/i.exec(image)?.[1];
  if (!data) throw new HttpError(400, 'The look-alike reference must be a base64 image.');
  const max = LOOKALIKE_PROFILES[level].referenceMaxDimension;
  try {
    const bytes = await sharp(Buffer.from(data, 'base64'), { limitInputPixels: 50_000_000 })
      .autoOrient()
      .resize({ width: max, height: max, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 85 })
      .toBuffer();
    return 'data:image/jpeg;base64,' + bytes.toString('base64');
  } catch {
    throw new HttpError(400, 'Could not read the look-alike reference image.');
  }
}

/** Detail extracted before the reference image is resized for rendering. */
export function lookalikeStylingPrompt(spec: FaceSpec): string {
  const hairstyle = [
    spec.hairStyleDetails,
    spec.hairStyle,
    spec.hairLength && spec.hairLength + ' length',
    spec.hairTexture && spec.hairTexture + ' texture',
    spec.hairColor && spec.hairColor + ' color',
  ].filter(Boolean).join(', ');
  return [
    'Preserve reference styling at every resemblance level unless the user explicitly requests a change.',
    hairstyle && 'Hairstyle: ' + hairstyle,
    spec.facialAccessories?.length && 'Visible accessories: ' + spec.facialAccessories.join('; '),
    'Keep the placement, shape, and colors of visible accessories within the requested framing. Keep the reference necklace visible at the collar when the framing allows.',
  ].filter(Boolean).join('\n');
}
