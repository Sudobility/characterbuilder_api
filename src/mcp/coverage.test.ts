/**
 * The MCP server must cover the API, route for route.
 *
 * This is what enforces "when the API changes, the MCP server changes with
 * it": a route added without a tool, or a tool left pointing at a route that
 * was renamed or removed, fails here. Fix it by updating the tool in
 * `src/mcp/tools/`, not by growing `ignore`.
 */
import { describe, expect, it } from 'vitest';
import {
  assertRouteCoverage,
  checkRouteCoverage,
  listAppRoutes,
} from '@sudobility/mcp_service/testing';
import { app } from '../app';
import { mcpTools } from './index';

const ignore = [
  // Called by RevenueCat, authenticated by a shared secret only RevenueCat and
  // the server hold (REVENUECAT_WEBHOOK_AUTH). Not something a user can call.
  'POST /api/v1/consumables/webhook',
];

describe('MCP route coverage', () => {
  it('has a tool for every route, and no tool for a route that is gone', () => {
    // Guard against a vacuous pass if route listing ever stops working.
    expect(listAppRoutes(app).length).toBeGreaterThan(50);
    assertRouteCoverage(app, mcpTools, { ignore });
    expect(checkRouteCoverage(app, mcpTools, { ignore })).toEqual({
      missing: [],
      stale: [],
    });
  });

  it('keeps the ignore list honest', () => {
    const served = new Set(listAppRoutes(app));
    for (const route of ignore) expect(served.has(route), route).toBe(true);
  });

  it('describes every tool and every input field', () => {
    for (const tool of mcpTools.list()) {
      expect(tool.description.length, tool.name).toBeGreaterThan(20);
      for (const [key, schema] of Object.entries(tool.input ?? {})) {
        expect(
          (schema as { description?: string }).description,
          `${tool.name}.${key}`
        ).toBeTruthy();
      }
    }
  });

  it('mounts the MCP endpoints', () => {
    const paths = new Set(listAppRoutes(app));
    for (const route of [
      'POST /mcp',
      'GET /mcp/info',
      'GET /mcp/plugin.zip',
      'GET /.well-known/oauth-authorization-server',
      'POST /oauth/token',
    ]) {
      expect(paths.has(route), route).toBe(true);
    }
  });

  it('lets any origin preflight the MCP endpoints, and only allowed ones the API', async () => {
    const preflight = (path: string) =>
      app.fetch(
        new Request(`http://t${path}`, {
          method: 'OPTIONS',
          headers: {
            origin: 'https://elsewhere.example',
            'access-control-request-method': 'POST',
          },
        })
      );
    expect(
      (await preflight('/mcp')).headers.get('access-control-allow-origin')
    ).toBe('*');
    expect(
      (await preflight('/oauth/token')).headers.get('access-control-allow-origin')
    ).toBe('*');
    expect(
      (await preflight('/api/v1/me')).headers.get('access-control-allow-origin')
    ).toBeNull();
  });

  it('challenges an unauthenticated MCP client and serves the plugin', async () => {
    const res = await app.fetch(
      new Request('http://t/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
    );
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain(
      '/.well-known/oauth-protected-resource/mcp'
    );

    const info = (
      (await (await app.fetch(new Request('http://t/mcp/info'))).json()) as {
        data: { auth: string; tool_count: number; skills: { name: string }[] };
      }
    ).data;
    expect(info.auth).toBe('oauth');
    expect(info.tool_count).toBe(mcpTools.list().length);
    expect(info.skills.length).toBeGreaterThan(0);

    const zip = await app.fetch(new Request('http://t/mcp/plugin.zip'));
    expect(zip.status).toBe(200);
    const bytes = Buffer.from(await zip.arrayBuffer());
    expect(bytes.subarray(0, 2).toString()).toBe('PK');
    for (const name of [
      'characterbuilder/.claude-plugin/plugin.json',
      'characterbuilder/.mcp.json',
      `characterbuilder/skills/${info.skills[0]!.name}/SKILL.md`,
    ]) {
      expect(bytes.includes(name), name).toBe(true);
    }
  });
});
