/** Tools for `routes/generation.ts`: compose, casting odds, describe/analyze, generation jobs, images. */
import { z } from 'zod';
import {
  BODY_SHAPES,
  HAIR_FULLNESS,
  MUSCLE_LEVELS,
  characterDemographicsSchema,
  characterHeightSchema,
  characterKindSchema,
  demographicsSchema,
  expressionSchema,
  hairStyleSchema,
  imageSizeSchema,
  lookalikeLevelSchema,
  sheetKindSchema,
  shotSchema,
} from '@sudobility/characterbuilder_types';
import { ApiError, type ToolSpec } from '@sudobility/mcp_service';
import { getMcpAppFetch } from '../app-fetch';
import { specInput } from './characters';
import {
  ENTITY_HEADER,
  cursorInput,
  dataUrlImage,
  entityIdInput,
  entityTool,
} from './helpers';

const kindInput = characterKindSchema
  .optional()
  .describe('What the character is: "human" (default) or an animal species.');

const demographicsInput = characterDemographicsSchema
  .optional()
  .describe(
    'Demographics that steer the traits left unset. Human: { ancestry, subPopulation, mix, sex, ageBand, ageYears, health, build }. ' +
      'Animal: { species, breed, mix, sex, ageStage, size }. All fields optional; unknown keys are rejected.'
  );

const characterIdInput = z
  .string()
  .optional()
  .describe('Id (`chr_...`) of a saved character, from list_characters.');

const idempotencyKeyInput = z
  .string()
  .trim()
  .min(8)
  .max(200)
  .optional()
  .describe(
    'Your own unique key (8-200 characters) for this request. Retrying with the same key returns the first job instead of charging again.'
  );

/** `generationParamsSchema`, every field optional (the route applies the defaults). */
const paramsShape = {
  count: z.number().int().min(1).max(10).optional().describe('How many images to render, 1-10. Default 1. One credit each.'),
  size: imageSizeSchema.optional().describe('Aspect preset. Default "portrait".'),
  shot: shotSchema.optional().describe('Framing of the shot. Default "headshot".'),
  expression: expressionSchema.optional().describe('Facial expression to render. Default "neutral".'),
  artStyle: z
    .string()
    .optional()
    .describe('Art style id from list_visual_styles. Default "naturalistic". An unknown id is rejected.'),
  headModel: z
    .literal(true)
    .optional()
    .describe('Set true only when `referenceImage` is a render of the app’s interactive 3D head (humans only).'),
  preservePhotoHairstyle: z
    .literal(true)
    .optional()
    .describe('Keep the hairstyle visible in the reference photo. Humans only; needs a reference photo; excludes `requestedHairstyle`.'),
  requestedHairstyle: hairStyleSchema
    .optional()
    .describe('A catalog hairstyle that overrides the photo’s or the spec’s. Humans only.'),
  lookalikeLevel: lookalikeLevelSchema
    .optional()
    .describe('How closely to resemble the reference photo. Needs a reference photo.'),
  seed: z.number().int().min(0).optional().describe('Deterministic seed. Omit for a random result each time.'),
  styleNote: z
    .string()
    .trim()
    .max(600)
    .optional()
    .describe('Free-text styling appended to the prompt, e.g. lighting or mood. Up to 600 characters.'),
  conformity: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe(
      'The "Look" level, 0-1: the share of unset traits drawn from good-looking odds instead of population odds. Default 0.7; 0 means population odds only.'
    ),
};

const imageId = z
  .string()
  .describe('Image id (`img_...`), from a generation’s `images` or list_character_images.');

export const generationTools: ToolSpec[] = [
  entityTool({
    name: 'compose_prompt',
    description:
      'Return the image prompt a character would be rendered from, without generating anything. Returns { prompt }. Free. ' +
      'Give exactly one of `characterId` (a saved character) or `spec` (an inline spec).',
    route: 'POST /api/v1/compose',
    input: {
      characterId: characterIdInput,
      kind: kindInput,
      spec: specInput,
      params: z
        .object(paramsShape)
        .optional()
        .describe('Render settings that shape the prompt (shot, expression, art style, style note...).'),
    },
    annotations: { readOnlyHint: true },
  }),
  entityTool({
    name: 'get_trait_distributions',
    description:
      'Get the casting odds for a human’s demographics: for each facial trait, the probability of each value. Returns { demographics, distributions }. ' +
      'These are the odds generate_images samples for traits the spec leaves unset. Free, except that a `subPopulation` triggers an LLM refinement ' +
      'that costs credits (1 by default); when the balance is short the static odds are returned instead.',
    route: 'POST /api/v1/distributions',
    input: {
      ancestry: demographicsSchema.shape.ancestry.describe('Broad ancestry group.'),
      subPopulation: demographicsSchema.shape.subPopulation.describe(
        'Free-text sub-population narrowing the ancestry, e.g. "Korean", "Igbo". Up to 120 characters. Triggers the paid refinement.'
      ),
      mix: demographicsSchema.shape.mix.describe(
        'Mixed ancestry: one or two parents, each { ancestry?, subPopulation? }. Supersedes the top-level ancestry and subPopulation.'
      ),
      sex: demographicsSchema.shape.sex.describe('Sex.'),
      ageBand: demographicsSchema.shape.ageBand.describe('Age band. Use this or `ageYears`.'),
      ageYears: demographicsSchema.shape.ageYears.describe('Age in years, 1-120.'),
      health: demographicsSchema.shape.health.describe('General health state.'),
      build: demographicsSchema.shape.build.describe('Body build.'),
    },
  }),
  entityTool({
    name: 'describe_to_spec',
    description:
      'Turn a free-text description of a character’s appearance into a structured spec with an LLM. Returns { spec }: a partial spec holding only the ' +
      'traits the text implies. Costs credits (1 by default), refunded if the model call fails; 402 when the balance is short. ' +
      'Feed the result to generate_images or create_character.',
    route: 'POST /api/v1/describe',
    input: {
      description: z
        .string()
        .trim()
        .min(1)
        .max(4000)
        .describe('The appearance in plain words, e.g. "a weathered fisherman in his 60s, deep-set grey eyes". Up to 4000 characters.'),
      kind: kindInput,
      demographics: demographicsInput,
    },
  }),
  entityTool({
    name: 'analyze_image_to_spec',
    description:
      'Read a photo of a face (or an animal) into a structured spec with a vision model. Returns { spec }: a partial spec holding only the traits the ' +
      'photo shows. Costs credits (1 by default), refunded if the model call fails; 402 when the balance is short. The photo is not stored.',
    route: 'POST /api/v1/analyze',
    input: {
      image: dataUrlImage().describe('The photo as a data URL: `data:image/<type>;base64,<data>`. Up to 15,000,000 characters.'),
      kind: kindInput,
      demographics: demographicsInput,
    },
  }),
  entityTool({
    name: 'generate_images',
    description:
      'Start an image generation job. Returns the Generation at once with status "pending" (id, status, images, creditsSpent, error, params, prompt): ' +
      'it is ASYNCHRONOUS, so poll get_generation with its id until status is "succeeded" or "failed". ' +
      'Spends credits: `params.count` credits are reserved up front (402 when the balance is short) and 1 is kept per image actually delivered; the rest is refunded. ' +
      'Traits the spec leaves unset are cast at random, steered by `demographics` and `params.conformity`, so each image gets its own fully cast spec. ' +
      'With `characterId` and no `spec` the saved spec is rendered; with both, the given spec is rendered and the images are attached to that character. ' +
      'One job runs at a time per user; others queue.',
    route: 'POST /api/v1/generate',
    input: {
      characterId: characterIdInput,
      kind: kindInput,
      spec: specInput,
      demographics: demographicsInput,
      description: z
        .string()
        .trim()
        .max(4000)
        .optional()
        .describe('Free-text description appended verbatim to the composed prompt. Up to 4000 characters.'),
      imageNote: z.string().trim().max(400).optional().describe('A note stored with the resulting images. Up to 400 characters.'),
      params: z.object(paramsShape).optional().describe('Render settings. Every field is optional and has a default.'),
      referenceImage: dataUrlImage()
        .optional()
        .describe('A reference photo to condition on, as a data URL (`data:image/...;base64,...`). Required for lookalikeLevel, preservePhotoHairstyle and headModel.'),
      referenceImages: z
        .array(dataUrlImage())
        .max(6)
        .optional()
        .describe('Up to 6 extra reference images as data URLs, e.g. outfit photos.'),
      hairstyleReference: dataUrlImage(750_000)
        .optional()
        .describe('A picture of the chosen catalog hairstyle, as a data URL of at most 750,000 characters. Only with `params.requestedHairstyle`.'),
      idempotencyKey: idempotencyKeyInput,
    },
  }),
  entityTool({
    name: 'generate_sheet',
    description:
      'Start one stage of a character sheet. Returns the Generation at once with status "pending"; it is ASYNCHRONOUS, so poll get_generation. ' +
      'Stages build on each other: "head-sheet" (8 directions of the head, from a headshot) -> "body-sheet" (front/back/side body, from a chosen head-sheet image) -> ' +
      '"clothed-sheet" (the same views dressed, from a chosen body-sheet image). ' +
      'Spends credits: 8 are reserved for a head sheet and 3 for the others (402 when short); 1 is kept per image delivered and the rest refunded.',
    route: 'POST /api/v1/generate/sheet',
    input: {
      kind: sheetKindSchema.describe('Which stage to render.'),
      sourceImageId: z
        .string()
        .optional()
        .describe(
          'Id (`img_...`) of the stored image to build from. Required for body-sheet (a head-sheet image) and clothed-sheet (a body-sheet image). ' +
            'For head-sheet give this or `referenceImage`, not both.'
        ),
      referenceImage: dataUrlImage()
        .optional()
        .describe('head-sheet only: an uploaded headshot as a data URL, instead of `sourceImageId`.'),
      traits: z
        .object({
          hairFullness: z.enum(HAIR_FULLNESS).optional().describe('How full the hair is across the turnaround.'),
          marksBehindHead: z.string().trim().max(400).optional().describe('Marks or features on the back or sides of the head.'),
          note: z.string().trim().max(600).optional().describe('Any other guidance for the head sheet.'),
        })
        .optional()
        .describe('head-sheet only: optional guidance.'),
      body: z
        .object({
          height: characterHeightSchema.optional(),
          heightCm: z.number().int().min(80).max(260).optional().describe('Height in centimetres, 80-260.'),
          weightKg: z.number().int().min(20).max(400).optional().describe('Weight in kilograms, 20-400.'),
          bodyShape: z.enum(BODY_SHAPES).optional().describe('Overall body shape.'),
          muscle: z.enum(MUSCLE_LEVELS).optional().describe('Muscle definition.'),
          note: z.string().trim().max(600).optional().describe('Any other guidance for the body.'),
        })
        .optional()
        .describe('body-sheet only: the body to build. All fields optional.'),
      wardrobe: z
        .object({
          description: z.string().trim().min(1).max(1200).describe('The outfit to dress the body in. Up to 1200 characters.'),
          style: z.string().trim().max(300).optional().describe('One-line style tag, e.g. "1920s formal".'),
        })
        .optional()
        .describe('clothed-sheet only, and required for it: what the character wears.'),
      characterId: characterIdInput.describe('Saved character (`chr_...`) this sheet belongs to. Optional.'),
      idempotencyKey: idempotencyKeyInput,
    },
  }),
  entityTool(
    {
      name: 'list_generations',
      description:
        'List the workspace’s generation jobs, newest first. Returns { data: Generation[], pagination: { hasNextPage, nextCursor, pageSize } }; each Generation has ' +
        'id, kind ("face" or a sheet stage), status, images, creditsSpent, error, prompt, params, characterId, sourceImageId, createdAt.',
      route: 'GET /api/v1/generations',
      input: { ...cursorInput },
    },
    { raw: true }
  ),
  entityTool({
    name: 'get_generation',
    description:
      'Get one generation job with its images; this is how to poll a job started by generate_images or generate_sheet. Returns the Generation: ' +
      'status is "pending" or "running" while in progress, then "succeeded" (see `images`: id, url, spec, prompt, role) or "failed" (see `error`). ' +
      'Poll every few seconds; a render usually takes well under a few minutes.',
    route: 'GET /api/v1/generations/:id',
    input: { id: z.string().describe('Generation id (`gen_...`), from generate_images, generate_sheet or list_generations.') },
  }),
  entityTool({
    name: 'get_image_meta',
    description:
      'Get one image’s metadata: id, mimeType, url, width, height, kind, the fully cast `spec` and `prompt` it was rendered from, the generation `params`, ' +
      'role, shot, note and owning characterId. Use it to re-render a variation with the same settings, or to save the image’s spec as a character.',
    route: 'GET /api/v1/images/:id/meta',
    input: { id: imageId },
  }),
  {
    name: 'download_image',
    description:
      'Download one image’s bytes. Returns { id, mimeType, sizeBytes, base64 }. Images are large (often over 1 MB, more as base64): call this only when ' +
      'the pixels themselves are needed, and prefer get_image_meta otherwise. Fails without returning data when the image is larger than `maxBytes`.',
    route: 'GET /api/v1/images/:id',
    input: {
      id: imageId,
      maxBytes: z
        .number()
        .int()
        .min(1)
        .max(20_000_000)
        .optional()
        .describe('Refuse an image larger than this many bytes. Default 2,000,000.'),
      ...entityIdInput,
    },
    // The route answers with raw bytes, which the default (JSON) handler cannot carry.
    run: async (args, api, ctx) => {
      const headers = new Headers();
      for (const name of ['authorization', ENTITY_HEADER]) {
        const value = ctx.header(name);
        if (value) headers.set(name, value);
      }
      if (args.entityId) headers.set(ENTITY_HEADER, args.entityId);
      const response = await getMcpAppFetch()(
        new Request(`${api.baseUrl}/api/v1/images/${api.seg(args.id)}`, { headers })
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new ApiError(body?.error ?? `${response.status} ${response.statusText}`.trim(), response.status);
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      const limit = args.maxBytes ?? 2_000_000;
      if (bytes.byteLength > limit) {
        throw new Error(`The image is ${bytes.byteLength} bytes, over maxBytes (${limit}). Raise maxBytes to download it.`);
      }
      return {
        id: args.id,
        mimeType: response.headers.get('content-type') ?? 'application/octet-stream',
        sizeBytes: bytes.byteLength,
        base64: bytes.toString('base64'),
      };
    },
  },
];
