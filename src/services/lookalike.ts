import sharp from 'sharp';
import { HAIRSTYLE_CATALOG, LOOKALIKE_PROFILES, type FaceSpec, type HairStyle, type LookalikeLevel } from '@sudobility/characterbuilder_types';
import { HttpError } from '../lib/errors';

export const UPRIGHT_REFERENCE_PORTRAIT = [
  'Required portrait pose: re-pose the subject for a centered, straight-on portrait at eye level.',
  'Keep the neck and head upright, the nose centered over the chin, the eyes on a level horizontal line, and the shoulders square to the camera when visible. The subject looks directly at the camera.',
  'Correct any tilt, turn, or pitch in the reference head and keep the camera level. Use each reference for its assigned facial features, likeness, or hairstyle while rendering the new pose.',
].join(' ');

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
export function lookalikeStylingPrompt(spec: FaceSpec, replaceHairstyle = false): string {
  const hairstyle = [
    spec.hairStyleDetails,
    spec.hairStyle,
    spec.hairLength && spec.hairLength + ' length',
    spec.hairTexture && spec.hairTexture + ' texture',
    spec.hairColor && spec.hairColor + ' color',
  ].filter(Boolean).join(', ');
  return [
    replaceHairstyle
      ? 'Use the photo for the selected level of resemblance and visible accessories. Replace its hairstyle with the requested hairstyle.'
      : 'Preserve reference styling at every resemblance level unless the user explicitly requests a change.',
    hairstyle && 'Hairstyle: ' + hairstyle,
    spec.facialAccessories?.length && 'Visible accessories: ' + spec.facialAccessories.join('; '),
    'Keep the placement, shape, and colors of visible accessories within the requested framing. Keep the reference necklace visible at the collar when the framing allows.',
  ].filter(Boolean).join('\n');
}

export function requestedHairstylePrompt(style: HairStyle, details?: string): string {
  const match = HAIRSTYLE_CATALOG.find(({ id }) => id === style);
  return [
    `Required hairstyle: ${match?.label ?? style.replaceAll('-', ' ')}.`,
    match && 'description' in match ? `${match.description.replace(/\.$/, '')}.` : '',
    details ? `Additional details: ${details}.` : '',
    'Use this hairstyle even if the references or other instructions show different hair. Keep the head in frame so the hairstyle is clearly recognizable.',
  ].filter(Boolean).join(' ');
}
