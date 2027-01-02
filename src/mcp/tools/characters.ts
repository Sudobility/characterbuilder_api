/** Tools for `routes/characters.ts`: saved characters and their images. */
import { z } from 'zod';
import { characterHeightSchema, characterKindSchema } from '@sudobility/characterbuilder_types';
import type { ToolSpec } from '@sudobility/mcp_service';
import { cursorInput, entityTool } from './helpers';

const characterId = z
  .string()
  .describe('Character id (`chr_...`), from list_characters or create_character.');

export const specInput = z
  .record(z.string(), z.unknown())
  .optional()
  .describe(
    'The character’s structured appearance: a FaceSpec for a human, or the species’ spec for an animal. ' +
      'An object of trait keys to catalog values; every trait is optional and unset ones are cast at generation time. ' +
      'Call describe_character_spec with the kind for the exact keys and allowed values. The route rejects unknown values with 400.'
  );

const heightInput = characterHeightSchema.describe(
  'Standing height without shoes for humans, sitting height for animals. Use whole cm or total inches in 0.25 increments.'
);

const kindInput = characterKindSchema
  .optional()
  .describe('What the character is: "human" (default) or an animal species.');

export const characterTools: ToolSpec[] = [
  entityTool(
    {
      name: 'list_characters',
      description:
        'List the workspace’s saved characters, most recently updated first. Returns { data: Character[], pagination: { hasNextPage, nextCursor, pageSize } }; ' +
        'each Character has id, name, kind, role, notes, height, spec, previewImageId, createdAt, updatedAt. Requires workspace membership.',
      route: 'GET /api/v1/characters',
      input: { ...cursorInput },
    },
    { raw: true }
  ),
  entityTool({
    name: 'create_character',
    description:
      'Save a new character in the workspace. Returns the created Character (id, name, kind, role, notes, height, spec, previewImageId, timestamps). ' +
      'Typical use: name a result you liked by passing that image’s `spec` and its id as `previewImageId`. Costs no credits.',
    route: 'POST /api/v1/characters',
    input: {
      name: z.string().trim().min(1).max(120).describe('Display name, 1-120 characters.'),
      kind: kindInput,
      role: z
        .string()
        .trim()
        .max(200)
        .optional()
        .describe('The character’s role in the story or project, up to 200 characters.'),
      notes: z.string().trim().max(4000).optional().describe('Free-text notes, up to 4000 characters.'),
      upright: z.boolean().optional().describe('Standing anthropomorphic animal. Changing posture requires a new height.'),
      height: heightInput,
      spec: specInput,
      previewImageId: z
        .string()
        .optional()
        .describe('Id (`img_...`) of a generated image to use as the character’s hero image.'),
    },
  }),
  entityTool({
    name: 'get_character',
    description:
      'Get one saved character by id. Returns the Character (id, name, kind, role, notes, height, spec, previewImageId, timestamps). ' +
      '404 when it is not in this workspace.',
    route: 'GET /api/v1/characters/:id',
    input: { id: characterId },
  }),
  entityTool({
    name: 'update_character',
    description:
      'Update a saved character. Only the fields provided change; at least one is required. Returns the updated Character. ' +
      'Passing `spec` replaces the whole spec. Setting `name` to null un-names the character, which hides it from the Characters list but keeps it and its images.',
    route: 'PATCH /api/v1/characters/:id',
    input: {
      id: characterId,
      name: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .nullable()
        .optional()
        .describe('New name, or null to clear it.'),
      kind: kindInput,
      role: z.string().trim().max(200).nullable().optional().describe('New role, or null to clear it.'),
      upright: z.boolean().optional().describe('Standing anthropomorphic animal. Changing posture requires a new height.'),
      height: heightInput.optional().describe(heightInput.description!),
      notes: z.string().trim().max(4000).nullable().optional().describe('New notes, or null to clear them.'),
      spec: specInput,
      previewImageId: z
        .string()
        .nullable()
        .optional()
        .describe('Image id (`img_...`) for the hero image, or null to clear it.'),
    },
  }),
  entityTool({
    name: 'delete_character',
    description:
      'Permanently delete a saved character. Returns { deleted: true }. Irreversible. Its generated images stay in the generation history.',
    route: 'DELETE /api/v1/characters/:id',
    input: { id: characterId },
  }),
  entityTool({
    name: 'list_character_images',
    description:
      'List every image that belongs to a character. Returns GeneratedImage[]: id, mimeType, url, width, height, spec, prompt, role, shot, note, characterId.',
    route: 'GET /api/v1/characters/:id/images',
    input: { id: characterId },
  }),
  entityTool({
    name: 'update_character_image_note',
    description:
      'Set or clear the note on one of a character’s images. Returns the updated image.',
    route: 'PATCH /api/v1/characters/:id/images/:imageId',
    input: {
      id: characterId,
      imageId: z.string().describe('Image id (`img_...`), from list_character_images.'),
      note: z
        .string()
        .trim()
        .max(400)
        .nullable()
        .describe('The note, up to 400 characters, or null to clear it.'),
    },
  }),
  entityTool({
    name: 'remove_character_image',
    description:
      'Detach an image from a character. Returns the updated Character. The image itself is kept (it stays in the generation history); only the ' +
      'association and its note are removed. If it was the hero image, the preview moves to the newest remaining image or is cleared.',
    route: 'DELETE /api/v1/characters/:id/images/:imageId',
    input: {
      id: characterId,
      imageId: z.string().describe('Image id (`img_...`), from list_character_images.'),
    },
    annotations: { destructiveHint: false },
  }),
];
