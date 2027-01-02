/**
 * The MCP server end to end, against a real LOCAL database: an MCP client signs
 * a user in through OAuth, then drives the API through tools, with the app's
 * real auth middleware. Only the login itself is the dev token (AUTH_TEST_MODE),
 * and the image provider is replaced.
 *
 * Like app.db.test.ts this is excluded from the default run, forces a local
 * test database, and skips when no local Postgres is reachable.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';
import sharp from 'sharp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const TEST_DB = 'characterbuilder_apitest';
const LOCAL_PG = `postgres://localhost:${Number(process.env.CHARACTERBUILDER_TEST_PGPORT ?? 5432)}`;
const LOCAL = `${LOCAL_PG}/${TEST_DB}`;

const BASE = 'http://localhost:8039';
const REDIRECT = 'http://localhost:49152/callback';
const VERIFIER = 'e2e-verifier-'.padEnd(64, 'x');
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const USER = { uid: 'dbt-mcp-user', email: 'mcp-e2e@example.test' };
const LOGIN = `dev:${USER.uid}:${USER.email}`;

let ready = false;
let appFetch: (request: Request) => Response | Promise<Response>;

beforeAll(async () => {
  try {
    const admin = postgres(`${LOCAL_PG}/postgres`, { onnotice: () => {} });
    try {
      await admin`CREATE DATABASE ${admin.unsafe(TEST_DB)}`;
    } catch (e) {
      if ((e as { code?: string }).code !== '42P04') throw e;
    } finally {
      await admin.end({ timeout: 5 });
    }
    // Point the app at the local test DB BEFORE the db module connects.
    process.env.DATABASE_URL = LOCAL;
    process.env.AUTH_TEST_MODE = '1';
    const { initDatabase } = await import('../db');
    await initDatabase();
    const { app } = await import('../app');
    appFetch = (request) => app.fetch(request);
    ready = true;
  } catch {
    ready = false; // No local Postgres: skip the suite rather than fail.
  }
});

afterAll(async () => {
  if (!ready) return;
  const { closeDatabase } = await import('../db');
  await closeDatabase();
});

const call = (path: string, init?: RequestInit) =>
  appFetch(new Request(BASE + path, init));

const form = (fields: Record<string, string>): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields).toString(),
});

async function startAuthorization() {
  const registered = await call('/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'E2E Client',
      redirect_uris: ['http://localhost/callback'],
    }),
  });
  expect(registered.status).toBe(201);
  const clientId = ((await registered.json()) as { client_id: string }).client_id;
  const authorize = await call(
    `/oauth/authorize?response_type=code&client_id=${clientId}&state=s` +
      `&redirect_uri=${encodeURIComponent(REDIRECT)}` +
      `&code_challenge=${CHALLENGE}&code_challenge_method=S256`
  );
  expect(authorize.status).toBe(302);
  const consent = new URL(authorize.headers.get('location')!);
  expect(consent.pathname).toBe('/oauth/authorize');
  return { clientId, requestId: consent.searchParams.get('request_id')! };
}

/** What an MCP client and the web app's approval page do, in order. */
async function signIn() {
  const { clientId, requestId } = await startAuthorization();
  const approved = await call(`/oauth/requests/${requestId}/approve`, {
    method: 'POST',
    headers: { authorization: `Bearer ${LOGIN}` },
  });
  expect(approved.status).toBe(200);
  const { data } = (await approved.json()) as { data: { redirect_to: string } };
  const code = new URL(data.redirect_to).searchParams.get('code')!;
  const exchanged = await call(
    '/oauth/token',
    form({
      grant_type: 'authorization_code',
      code,
      code_verifier: VERIFIER,
      client_id: clientId,
      redirect_uri: REDIRECT,
    })
  );
  expect(exchanged.status).toBe(200);
  const tokens = (await exchanged.json()) as {
    access_token: string;
    refresh_token: string;
  };
  return {
    clientId,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
  };
}

async function connect(headers: Record<string, string>) {
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
    requestInit: { headers },
    fetch: async (input, init) => appFetch(new Request(String(input), init)),
  });
  const client = new Client({ name: 'e2e', version: '0.0.0' });
  await client.connect(transport);
  return client;
}

type ToolResult = { isError?: boolean; content: { text: string }[] };
const text = (result: unknown): string => (result as ToolResult).content[0]!.text;
const data = (result: unknown) => {
  expect((result as ToolResult).isError, text(result)).toBeFalsy();
  return JSON.parse(text(result));
};

describe('MCP server (end to end)', () => {
  it('signs in through OAuth and works as that user', async () => {
    if (!ready) return;
    const { accessToken } = await signIn();
    const client = await connect({ authorization: `Bearer ${accessToken}` });
    const tool = (name: string, args: Record<string, unknown> = {}) =>
      client.callTool({ name, arguments: args });

    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(50);

    // The routes see the user who approved, through the real auth middleware.
    expect(data(await tool('get_me')).userId).toBe(USER.uid);
    const entities = data(await tool('list_entities')) as {
      id: string;
      entityType: string;
    }[];
    const personal = entities.find((e) => e.entityType === 'personal')!;
    expect(personal).toBeTruthy();
    const sample = await sharp({create:{width:24,height:24,channels:3,background:'red'}}).png().toBuffer();
    const submitted = data(await tool('studio_action', {entityId:personal.id,action:{
      op:'piece',generate:false,image:'data:image/png;base64,'+sample.toString('base64'),
      piece:{name:'Test scarf',slot:'Neckwear',description:'Red scarf',tags:'warm'}
    }}));
    await vi.waitFor(async()=>{
      const job=data(await tool('studio_job',{id:submitted.id,entityId:personal.id}));
      expect(job.state).toBe('done');
      const studio=data(await tool('list_studio',{entityId:personal.id}));
      expect(studio.entries.some((e:{id:string})=>e.id===job.result)).toBe(true);
    },{timeout:5000});

    const created = data(
      await tool('create_character', {
        name: 'MCP E2E',
        height: { unit: 'in', value: 66.75 },
        spec: { sex: 'female' },
        entityId: personal.id,
      })
    );
    expect(created.id).toMatch(/^chr_/);
    try {
      // The paginated lists keep their pagination.
      const listed = data(await tool('list_characters', { limit: 200 }));
      expect(listed.pagination).toBeTruthy();
      expect(listed.data.map((c: { id: string }) => c.id)).toContain(created.id);

      const updated = data(
        await tool('update_character', { id: created.id, role: 'lead' })
      );
      expect(updated.role).toBe('lead');
      expect(updated.height).toEqual({ unit: 'in', value: 66.75 });
      const missingHeight = await tool('create_character', { name: 'Missing height' });
      expect((missingHeight as ToolResult).isError).toBe(true);

      const composed = data(await tool('compose_prompt', { characterId: created.id }));
      expect(typeof composed.prompt).toBe('string');

      // Bad input is stopped by the tool's own schema, before any route runs.
      const invalid = await tool('create_character', { name: '' });
      expect((invalid as ToolResult).isError).toBe(true);

      // A route's refusal comes back with its status and message.
      const missing = await tool('get_character', { id: 'chr_nope' });
      expect((missing as ToolResult).isError).toBe(true);
      expect(text(missing)).toMatch(/CharacterBuilder API error \(HTTP 404\)/);

      // A workspace the user is not in is as closed to the tool as to the REST API.
      const foreign = await tool('list_characters', {
        entityId: '00000000-0000-4000-8000-000000000000',
      });
      expect((foreign as ToolResult).isError).toBe(true);
    } finally {
      data(await tool('delete_character', { id: created.id }));
    }

    const schema = data(await tool('describe_character_spec', { kind: 'human' }));
    expect(schema.schema.properties.sex).toBeTruthy();
    await client.close();
  });

  it('generates through the tools and downloads the image bytes', async () => {
    if (!ready) return;
    const bytes = await sharp({
      create: { width: 16, height: 16, channels: 3, background: 'blue' },
    })
      .png()
      .toBuffer();
    const { setRenderImage, resetRenderImage } = await import('../services/jobs');
    setRenderImage(vi.fn(async () => ({ bytes, mimeType: 'image/png' })));
    try {
      const { accessToken } = await signIn();
      const client = await connect({ authorization: `Bearer ${accessToken}` });
      const tool = (name: string, args: Record<string, unknown> = {}) =>
        client.callTool({ name, arguments: args });

      data(await tool('dev_topup_credits', { credits: 5 }));
      const job = data(await tool('generate_images', { spec: { sex: 'male' } }));
      expect(job.status).toMatch(/pending|running|succeeded/);
      let done = job;
      await vi.waitFor(
        async () => {
          done = data(await tool('get_generation', { id: job.id }));
          expect(done.status).toBe('succeeded');
        },
        { timeout: 10000, interval: 200 }
      );
      const imageId = done.images[0].id as string;
      expect(data(await tool('get_image_meta', { id: imageId })).id).toBe(imageId);

      const image = data(await tool('download_image', { id: imageId }));
      expect(image.mimeType).toBe('image/png');
      expect(image.sizeBytes).toBeGreaterThan(0);
      expect(Buffer.from(image.base64, 'base64').subarray(1, 4).toString()).toBe('PNG');

      const tooBig = await tool('download_image', { id: imageId, maxBytes: 1 });
      expect((tooBig as ToolResult).isError).toBe(true);
      const gone = await tool('download_image', { id: 'img_nope' });
      expect(text(gone)).toMatch(/HTTP 404/);
      await client.close();
    } finally {
      resetRenderImage();
    }
  });

  it('lets the REST API accept the MCP access token as the same user', async () => {
    if (!ready) return;
    const { accessToken } = await signIn();
    const res = await call('/api/v1/me', {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { userId: string } }).data.userId).toBe(
      USER.uid
    );
  });

  it('passes an entity API key straight through, with the key’s own limits', async () => {
    if (!ready) return;
    const { accessToken } = await signIn();
    const owner = await connect({ authorization: `Bearer ${accessToken}` });
    const entities = data(
      await owner.callTool({ name: 'list_entities', arguments: {} })
    ) as { entitySlug: string; entityType: string }[];
    const { entitySlug } = entities.find((e) => e.entityType === 'personal')!;
    const key = data(
      await owner.callTool({
        name: 'create_entity_api_key',
        arguments: { entitySlug, key_name: 'mcp-e2e' },
      })
    );
    expect(key.key).toMatch(/^cbuilder_/);
    try {
      const client = await connect({ authorization: `Bearer ${key.key}` });
      data(await client.callTool({ name: 'list_characters', arguments: {} }));
      const account = await client.callTool({ name: 'get_me', arguments: {} });
      expect(text(account)).toMatch(/HTTP 403/);
      await client.close();
    } finally {
      const keys = data(
        await owner.callTool({
          name: 'list_entity_api_keys',
          arguments: { entitySlug },
        })
      ) as { id: string; keyName?: string; key_name?: string }[];
      for (const k of keys) {
        if ((k.keyName ?? k.key_name) === 'mcp-e2e') {
          data(
            await owner.callTool({
              name: 'revoke_entity_api_key',
              arguments: { entitySlug, keyId: k.id },
            })
          );
        }
      }
      await owner.close();
    }
  });

  it('stops working when the grant is revoked', async () => {
    if (!ready) return;
    const { accessToken, refreshToken, clientId } = await signIn();
    const revoked = await call('/oauth/revoke', form({ token: refreshToken }));
    expect(revoked.status).toBe(200);

    const mcpCall = await call('/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${accessToken}`,
      },
      body: '{}',
    });
    expect(mcpCall.status).toBe(401);
    const rest = await call('/api/v1/me', {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(rest.status).toBe(401);

    const refreshed = await call(
      '/oauth/token',
      form({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: clientId,
      })
    );
    expect(refreshed.status).toBe(400);
  });

  it('will not approve a connection with an MCP token', async () => {
    if (!ready) return;
    const { accessToken } = await signIn();
    const { requestId } = await startAuthorization();
    const attempt = await call(`/oauth/requests/${requestId}/approve`, {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(attempt.status).toBe(401);
  });
});
