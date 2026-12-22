import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { LOOKALIKE_LEVELS, LOOKALIKE_PROFILES } from '@sudobility/characterbuilder_types';
import { portraitRequestSchema } from '../lib/portrait-request';
import { lookalikeStylingPrompt, requestedHairstylePrompt, resizeLookalikeReference } from './lookalike';
import { facePhotoAnalysisInput, sanitizePhotoFaceSpec } from './shapeshyft';

describe('look-alike levels', () => {
  it('uses catalog details and gives a selected hairstyle priority over reference hair', () => {
    const requestedHairstyle = 'saudi-bridal-updo';
    const params = { requestedHairstyle };
    expect(portraitRequestSchema.parse({ params }).params.requestedHairstyle).toBe(requestedHairstyle);
    expect(portraitRequestSchema.safeParse({
      params: { ...params, preservePhotoHairstyle: true },
      referenceImage: 'data:image/png;base64,AA==',
    }).success).toBe(false);
    expect(requestedHairstylePrompt(requestedHairstyle)).toContain(
      'Required hairstyle: Saudi bridal updo. A sculpted low bridal chignon with glossy side-swept waves and discreet pearl pins.'
    );
    expect(lookalikeStylingPrompt({}, true)).toContain('Replace its hairstyle');
  });

  it('requires the uploaded hairstyle photo separately from an approved 3D head', () => {
    const photo = 'data:image/png;base64,AA==';
    const head = 'data:image/jpeg;base64,AAAA';
    const photoOnly = { params: { preservePhotoHairstyle: true as const } };
    const withHead = { params: { ...photoOnly.params, headModel: true as const }, referenceImage: head };
    expect(portraitRequestSchema.safeParse(photoOnly).success).toBe(false);
    expect(portraitRequestSchema.parse({
      ...photoOnly, referenceImage: photo,
    }).params).toMatchObject({ preservePhotoHairstyle: true });
    expect(portraitRequestSchema.safeParse(withHead).success).toBe(false);
    expect(portraitRequestSchema.parse({
      ...withHead, referenceImages: [photo],
    }).referenceImages).toEqual([photo]);
  });

  it('retains old requests and requires a photo for a selected level', () => {
    expect(portraitRequestSchema.parse({}).params.lookalikeLevel).toBeUndefined();
    for (const level of LOOKALIKE_LEVELS) {
      const request = { params: { lookalikeLevel: level } };
      expect(portraitRequestSchema.safeParse(request).success).toBe(false);
      expect(portraitRequestSchema.parse({
        ...request, referenceImage: 'data:image/png;base64,AA==',
      }).params.lookalikeLevel).toBe(level);
    }
    expect(portraitRequestSchema.safeParse({
      params: { lookalikeLevel: 'exact' },
      referenceImage: 'data:image/png;base64,AA==',
    }).success).toBe(false);
  });

  it('keeps hairstyle details from analysis and omits the photo accessories', () => {
    const input = facePhotoAnalysisInput('data:image/png;base64,AA==');
    expect(input.attributes).toEqual(expect.arrayContaining(['hairColor', 'hairStyleDetails', 'facialAccessories']));
    const spec = sanitizePhotoFaceSpec({
      hairStyle: 'bun',
      hairColor: 'blonde',
      irisColor: null,
      hairStyleDetails: 'High braided bun with a left-side part',
      facialAccessories: ['Gold hoop in each ear', 'Silver chain with a green pendant'],
    });
    const prompt = lookalikeStylingPrompt(spec);
    expect(prompt).toContain('High braided bun with a left-side part');
    expect(spec.hairColor).toBe('blonde');
    expect(spec.irisColor).toBeUndefined();
    expect(prompt).not.toMatch(/Gold hoop|Silver chain|Visible accessories/);
    expect(prompt).toContain('unless the user explicitly requests a change');
    expect(sanitizePhotoFaceSpec({ facialAccessories: [] })).toEqual({});
  });

  it('makes a center part visible and confines the catalog guide to hair', () => {
    expect(requestedHairstylePrompt('center-part', undefined, true)).toContain(
      'central scalp line aligned with the middle of the forehead'
    );
    expect(requestedHairstylePrompt('center-part', undefined, true)).toContain(
      'The final reference image is the selected hairstyle guide'
    );
  });

  it('sends more reference detail at higher levels without changing aspect ratio', async () => {
    const photo = await sharp({
      create: { width: 1024, height: 512, channels: 3, background: 'white' },
    }).png().toBuffer();
    const dataUrl = 'data:image/png;base64,' + photo.toString('base64');
    for (const level of LOOKALIKE_LEVELS) {
      const resized = await resizeLookalikeReference(dataUrl, level);
      const result = await sharp(Buffer.from(resized.split(',')[1]!, 'base64')).metadata();
      expect(result.width).toBe(LOOKALIKE_PROFILES[level].referenceMaxDimension);
      expect(result.height).toBe(result.width! / 2);
    }
    await expect(resizeLookalikeReference('data:image/png;base64,AA==', 'low'))
      .rejects.toMatchObject({ status: 400 });
  });
});
