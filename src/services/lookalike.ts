import sharp from 'sharp';
import { HAIRSTYLE_CATALOG, LOOKALIKE_PROFILES, type FaceSpec, type HairStyle, type LookalikeLevel } from '@sudobility/characterbuilder_types';
import { HttpError } from '../lib/errors';

export const UPRIGHT_REFERENCE_PORTRAIT = [
  'Required portrait pose: re-pose the subject for a centered, straight-on portrait at eye level.',
  'Keep the neck and head upright, the nose centered over the chin, the eyes on a level horizontal line, and the shoulders square to the camera when visible. The subject looks directly at the camera.',
  'Correct any tilt, turn, or pitch in the reference head and keep the camera level. Use each reference for its assigned facial features, likeness, or hairstyle while rendering the new pose.',
].join(' ');

export const PORTRAIT_WARDROBE = [
  'Required wardrobe: the only visible garment is a plain, solid medium-gray crew-neck top. Crop above the waist to show only that top.',
  'Keep the neckline and both shoulders clear. Exclude jackets, undershirts, scarves, hats, bags, purses, backpacks, straps, lanyards, badges, logos, and handheld props.',
  'Show the subject with bare eyes, face, ears, and neck. Remove eyeglasses of every kind, sunglasses, jewelry, facial piercings, and visible hair ornaments. Preserve the requested hairstyle itself.',
  'Apply these requirements even when the reference images, hairstyle guide, description, or requested framing show or mention something else.',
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
      ? 'Use the photo for facial resemblance only. Replace its hairstyle with the requested hairstyle.'
      : 'Preserve the reference hairstyle unless the user explicitly requests a change.',
    hairstyle && 'Hairstyle: ' + hairstyle,
  ].filter(Boolean).join('\n');
}

export function requestedHairstylePrompt(style: HairStyle, details?: string, hasGuide = false): string {
  const match = HAIRSTYLE_CATALOG.find(({ id }) => id === style);
  const part = style === 'center-part'
    ? 'Show a clearly visible central scalp line aligned with the middle of the forehead and running back from the hairline toward the crown. The hair falls to either side of that line.'
    : style === 'side-part'
      ? 'Show a clearly visible off-center scalp line with the hair swept across from one side.'
      : '';
  return [
    `Required hairstyle: ${match?.label ?? style.replaceAll('-', ' ')}.`,
    match && 'description' in match ? `${match.description.replace(/\.$/, '')}.` : '',
    part,
    details ? `Additional details: ${details}.` : '',
    hasGuide && 'The final reference image is the selected hairstyle guide. Use it only for the part, cut, and arrangement.',
    'Use this hairstyle even if the references or other instructions show different hair. Keep the head in frame so the hairstyle is clearly recognizable.',
  ].filter(Boolean).join(' ');
}
