import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { generateRequestSchema, LOOKALIKE_LEVELS, LOOKALIKE_PROFILES } from '@sudobility/characterbuilder_types';
import { lookalikeStylingPrompt, resizeLookalikeReference } from './lookalike';
import { facePhotoAnalysisInput, sanitizePhotoFaceSpec } from './shapeshyft';

describe('look-alike levels', () => {
  it('retains old requests and requires a photo for a selected level', () => {
    expect(generateRequestSchema.parse({}).params.lookalikeLevel).toBeUndefined();
    for (const level of LOOKALIKE_LEVELS) {
      const request = { params: { lookalikeLevel: level } };
      expect(generateRequestSchema.safeParse(request).success).toBe(false);
      expect(generateRequestSchema.parse({
        ...request, referenceImage: 'data:image/png;base64,AA==',
      }).params.lookalikeLevel).toBe(level);
    }
    expect(generateRequestSchema.safeParse({
      params: { lookalikeLevel: 'exact' },
      referenceImage: 'data:image/png;base64,AA==',
    }).success).toBe(false);
  });

  it('keeps hairstyle and visible accessories from analysis in the render prompt', () => {
    const input = facePhotoAnalysisInput('data:image/png;base64,AA==');
    expect(input.attributes).toEqual(expect.arrayContaining(['hairStyleDetails', 'facialAccessories']));
    const spec = sanitizePhotoFaceSpec({
      hairStyle: 'bun',
      hairStyleDetails: 'High braided bun with a left-side part',
      facialAccessories: ['Gold hoop in each ear', 'Silver chain with a green pendant'],
    });
    const prompt = lookalikeStylingPrompt(spec);
    expect(prompt).toContain('High braided bun with a left-side part');
    expect(prompt).toContain('Gold hoop in each ear; Silver chain with a green pendant');
    expect(prompt).toContain('unless the user explicitly requests a change');
    expect(sanitizePhotoFaceSpec({ facialAccessories: [] })).toEqual({});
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
