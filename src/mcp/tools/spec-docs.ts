/**
 * Documentation tool: the character spec vocabulary.
 *
 * A spec (FaceSpec, or an animal species' spec) has far too many traits and
 * catalog values to repeat in the input schema of every tool that takes one,
 * so those tools accept a plain object and this tool returns the real schema on
 * demand. It calls no route; the routes still validate every spec.
 */
import { z } from 'zod';
import {
  characterKindSchema,
  specSchemaForKind,
} from '@sudobility/characterbuilder_types';
import type { ToolSpec } from '@sudobility/mcp_service';

export const specDocTools: ToolSpec[] = [
  {
    name: 'describe_character_spec',
    description:
      'Read the JSON Schema of a character spec: every trait key and its allowed values, for a human (FaceSpec) or one animal species. ' +
      'Read it before writing a `spec` by hand for create_character, update_character, compose_prompt or generate_images. Makes no API call and costs nothing.',
    input: {
      kind: characterKindSchema
        .optional()
        .describe('Which spec to describe: "human" (default) or an animal species.'),
    },
    run: async (args) => {
      const kind = args.kind ?? 'human';
      return {
        kind,
        schema: z.toJSONSchema(specSchemaForKind(kind), { io: 'input' }),
      };
    },
  },
];
