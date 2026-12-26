/** Tools for the routes in `src/app.ts`, `routes/index.ts`, `routes/me.ts` and `routes/resources.ts`. */
import { z } from 'zod';
import type { ToolSpec } from '@sudobility/mcp_service';

export const systemTools: ToolSpec[] = [
  {
    name: 'get_api_info',
    description:
      'Identify the CharacterBuilder API. Returns { name, version, status }. Public; no sign-in needed.',
    route: 'GET /',
  },
  {
    name: 'check_health',
    description:
      'Liveness check of the CharacterBuilder API. Returns { status: "ok", version }. Public; touches no database.',
    route: 'GET /health',
  },
  {
    name: 'check_readiness',
    description:
      'Readiness of the CharacterBuilder API. Returns { service, ok, firebase, imageGeneration, time }: `firebase` false means ' +
      'sign-in is not configured, `imageGeneration` false means generate/describe/analyze cannot reach the image provider. Public.',
    route: 'GET /health/ready',
  },
  {
    name: 'list_visual_styles',
    description:
      'List the art styles a generation can use. Returns { groups }: each group has id, name and its styles (id, name, description, sampleImageUrl). ' +
      'A style `id` is what generate_images and compose_prompt take as `params.artStyle`. Public.',
    route: 'GET /api/v1/visual-styles',
  },
  {
    name: 'get_me',
    description:
      'Get the signed-in user’s profile: { userId, email, displayName, credits, createdAt }. Creates the user row on first call. ' +
      'Requires sign-in; not available to entity API keys.',
    route: 'GET /api/v1/me',
  },
  {
    name: 'get_resources',
    description:
      'Read CharacterBuilder’s public resources catalog (help articles, guides, links), grouped into sections. Returns { sections }; ' +
      'an empty list when the central catalog cannot be reached. Public.',
    route: 'GET /api/v1/resources/data',
    input: {
      lang: z
        .string()
        .optional()
        .describe('Language code for the catalog text, e.g. "en", "ja". Default "en".'),
    },
  },
];
