import { z } from 'zod';
import {
  generateRequestSchema,
  generationParamsSchema,
  hairStyleSchema,
} from '@sudobility/characterbuilder_types';

// Extend both validation points. An older installed types package otherwise
// strips the hairstyle choice before enqueueing or when a worker reads a job.
export const portraitParamsSchema = generationParamsSchema.extend({
  requestedHairstyle: hairStyleSchema.optional(),
  preservePhotoHairstyle: z.literal(true).optional(),
});

export const portraitRequestSchema = generateRequestSchema.safeExtend({
  params: portraitParamsSchema.default(() => portraitParamsSchema.parse({})),
}).superRefine(({ kind, params, referenceImage, referenceImages }, ctx) => {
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
});

export type PortraitRequest = z.infer<typeof portraitRequestSchema>;
