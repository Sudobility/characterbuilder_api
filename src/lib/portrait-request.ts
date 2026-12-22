import { z } from 'zod';
import {
  generateRequestSchema,
  generationParamsSchema,
  hairStyleSchema,
  referenceImageSchema,
} from '@sudobility/characterbuilder_types';

// Extend both validation points. An older installed types package otherwise
// strips the hairstyle choice before enqueueing or when a worker reads a job.
export const portraitParamsSchema = generationParamsSchema.extend({
  requestedHairstyle: hairStyleSchema.optional(),
  preservePhotoHairstyle: z.literal(true).optional(),
});

export const portraitRequestSchema = generateRequestSchema.safeExtend({
  params: portraitParamsSchema.default(() => portraitParamsSchema.parse({})),
  hairstyleReference: referenceImageSchema.max(750_000).optional(),
}).superRefine(({ kind, params, referenceImage, referenceImages, hairstyleReference }, ctx) => {
  if (params.preservePhotoHairstyle && (
    kind !== 'human' || !(params.headModel ? referenceImages?.length : referenceImage)
  )) {
    ctx.addIssue({
      code: 'custom',
      path: ['referenceImage'],
      message: 'A reference photo is required to keep its hairstyle',
    });
  }
  if (params.requestedHairstyle && (kind !== 'human' || params.preservePhotoHairstyle)) {
    ctx.addIssue({
      code: 'custom',
      path: ['params', 'requestedHairstyle'],
      message: 'Choose either a catalog hairstyle or the hairstyle from the photo',
    });
  }
  if (hairstyleReference && !params.requestedHairstyle) {
    ctx.addIssue({
      code: 'custom',
      path: ['hairstyleReference'],
      message: 'A hairstyle guide requires an explicit catalog selection',
    });
  }
});

export type PortraitRequest = z.infer<typeof portraitRequestSchema>;
