/**
 * Shared pieces for the tool files.
 *
 * Most product routes run in a workspace (entity): `requireAuth` reads the
 * `X-Entity-Id` header, or falls back to the workspace the user used last.
 * `entityTool` gives such a tool an optional `entityId` argument and sends it
 * as that header; everything else is the default handler.
 */
import { z } from 'zod';
import {
  callRoute,
  parseRoute,
  type InProcessApi,
  type ToolSpec,
} from '@sudobility/mcp_service';

export const ENTITY_HEADER = 'x-entity-id';

export const entityIdInput = {
  entityId: z
    .string()
    .uuid()
    .optional()
    .describe(
      'Workspace to act in: the entity `id` (a UUID, from list_entities), sent as the X-Entity-Id header. ' +
        'The caller must be a member. Omit to use the workspace the user used last (their personal one by default). ' +
        'With an entity API key it must be omitted or equal the key’s own entity.'
    ),
};

/** `api` with a header and/or the raw (not unwrapped) body on every call. */
function withOptions(
  api: InProcessApi,
  options: { entityId?: string; raw?: boolean }
): InProcessApi {
  return {
    ...api,
    request: (method, path, opts) =>
      api.request(method, path, {
        ...opts,
        raw: options.raw ?? opts?.raw,
        headers: options.entityId
          ? { ...opts?.headers, [ENTITY_HEADER]: options.entityId }
          : opts?.headers,
      }),
  };
}

/**
 * A tool for a workspace-scoped route. `raw` keeps the whole response body
 * (the cursor-paginated lists carry `pagination` beside `data`).
 */
export function entityTool(
  spec: ToolSpec & { route: string },
  options: { raw?: boolean } = {}
): ToolSpec {
  const route = parseRoute(spec.route);
  return {
    ...spec,
    input: { ...spec.input, ...entityIdInput },
    run: async (args, api) => {
      const { entityId, ...rest } = args;
      return callRoute(
        spec,
        route,
        rest,
        withOptions(api, { entityId, raw: options.raw })
      );
    },
  };
}

/** A data-URL image, as the routes' `referenceImageSchema` requires. */
export const dataUrlImage = (max = 15_000_000) =>
  z.string().startsWith('data:image/').max(max);

export const cursorInput = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe('Page size, 1-200. Default 50.'),
  cursor: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional()
    .describe(
      'Opaque cursor from the previous page’s `pagination.nextCursor`. Omit for the first page.'
    ),
};
