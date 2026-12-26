/**
 * CharacterBuilder's MCP server, served by this API at `/mcp`
 * (@sudobility/mcp_service). Every tool wraps one route and calls it
 * in-process with the caller's credential, so the MCP surface is the REST API,
 * nothing more.
 *
 * KEEP THE TOOLS IN SYNC WITH THE ROUTES: `src/mcp/coverage.test.ts` fails when
 * a route has no tool or a tool names a route that is gone.
 *
 * Two ways in:
 *  - OAuth: the client sends the user to the web app to approve, and then acts
 *    as that user (the same reach as a Firebase ID token).
 *  - An entity API key (`Bearer cbuilder_...`) is passed straight through, for
 *    headless use; the routes authenticate it as they always do.
 *
 * This module must not import `middleware/auth.ts` (which imports it to accept
 * MCP access tokens).
 */
import { resolve } from 'node:path';
import {
  createMcpService,
  createPgOAuthStore,
  createToolRegistry,
  postgresJsRunner,
  type SqlRunner,
  type VerifiedIdentity,
} from '@sudobility/mcp_service';
import pkg from '../../package.json' with { type: 'json' };
import { getClient } from '../db';
import { parseDevToken } from '../lib/dev-token';
import { getEnv, isTestMode } from '../lib/env-helper';
import { verifyFirebaseToken } from '../services/firebase';
import { getMcpAppFetch } from './app-fetch';
import { allTools } from './tools';
import { ENTITY_HEADER } from './tools/helpers';

export { setMcpAppFetch } from './app-fetch';

export const mcpTools = createToolRegistry('CharacterBuilder API').addAll(allTools);

/** The database client is created on first use, so importing this connects to nothing. */
const run: SqlRunner = (strings, values) =>
  postgresJsRunner(getClient())(strings, values);

/** OAuth state: `mcp_oauth_{clients,requests,tokens}`, created by `initDatabase()`. */
export const mcpOAuthStore = createPgOAuthStore({ run });

/**
 * A real login, as `requireAuth` accepts one: a Firebase ID token of a full
 * (not anonymous) account, or a dev token when AUTH_TEST_MODE=1. This is the
 * ORIGINAL verifier, the only thing that can approve a new connection; it never
 * accepts an MCP access token.
 */
export async function verifyLoginToken(token: string): Promise<VerifiedIdentity> {
  const dev = isTestMode() ? parseDevToken(token) : null;
  if (dev) {
    return {
      uid: dev.uid,
      email: dev.email,
      email_verified: true,
      firebase: { sign_in_provider: 'test' },
    };
  }
  const { decoded, anonymous } = await verifyFirebaseToken(token);
  if (anonymous) throw new Error('Sign in with a full account');
  return decoded;
}

const appUrl = (
  getEnv('PUBLIC_APP_URL') ?? 'https://characterbuilder.app'
).replace(/\/+$/, '');

export const mcp = createMcpService({
  name: 'characterbuilder',
  title: 'CharacterBuilder',
  version: pkg.version,
  description:
    'CharacterBuilder designs consistent characters: a structured appearance spec (a FaceSpec for humans, or an animal species spec) is saved as a character and ' +
    'rendered into portraits and turnaround sheets. These tools manage characters, start and poll image generations, read credits, and manage workspaces.',
  instructions:
    'Start with list_entities to find the workspace to work in; pass its `id` as `entityId` to the product tools, or omit it for the user’s current workspace. ' +
    'Generation is asynchronous and spends credits (1 per delivered image): check get_credit_balance, call generate_images, then poll get_generation until ' +
    'status is "succeeded" or "failed". A spec is an object of trait keys; call describe_character_spec for the vocabulary, or describe_to_spec to get one from prose. ' +
    'To keep a result, pass that image’s `spec` and id to create_character.',
  fetch: getMcpAppFetch,
  tools: mcpTools,
  publicUrl: getEnv('API_URL'),
  // A client may pin a workspace for the whole connection with this header;
  // a tool's `entityId` argument overrides it.
  forwardHeaders: [ENTITY_HEADER],
  auth: {
    oauth: {
      store: mcpOAuthStore,
      verifyIdToken: verifyLoginToken,
      consentUrl: `${appUrl}/oauth/authorize`,
    },
    passthrough: (header) =>
      /^Bearer\s+cbuilder_/i.test(header('authorization') ?? ''),
  },
  plugin: {
    description:
      'CharacterBuilder character design: create characters, generate portraits and turnaround sheets, and manage workspaces and credits from Claude.',
    author: { name: 'Sudobility', email: 'support@sudobility.com' },
    homepage: appUrl,
    license: pkg.license,
    skillsDir: resolve(process.cwd(), 'skills'),
  },
});
