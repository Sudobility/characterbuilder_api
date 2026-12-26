/** The Hono app (no side effects at import). Boot lives in index.ts. */
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import {
  errorResponse,
  successResponse,
  type ApiInfoResponse,
  type HealthResponse,
} from '@sudobility/types';
import { getEnv, getEnvList } from './lib/env-helper';
import { log } from './lib/log';
import { HttpError } from './lib/errors';
import { healthData } from './lib/health';
import { requestId, requestLogger } from './middleware/request';
import routes from './routes';
import { mcp, setMcpAppFetch } from './mcp';

export function allowedOrigins(): string[] {
  const list = getEnvList('CORS_ORIGINS');
  if (list.length > 0) return list;
  const pub = getEnv('PUBLIC_APP_URL');
  return pub ? [pub.replace(/\/+$/, '')] : [];
}

export function corsOrigin(origin: string): string | null {
  const allowed = allowedOrigins();
  if (allowed.includes('*')) return origin || '*';
  return allowed.includes(origin) ? origin : null;
}

export const app = new Hono();

app.use('*', requestId);
app.use('*', requestLogger);
app.use('*', secureHeaders());
const apiCors = cors({
  origin: corsOrigin,
  allowHeaders: ['Authorization', 'Content-Type', 'X-Request-Id', 'X-Client', 'X-Entity-Id'],
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  exposeHeaders: ['X-Request-Id'],
  maxAge: 600,
});
/**
 * The MCP server's own paths answer any origin (MCP clients run anywhere) and
 * set their own CORS headers, so the app-origin allowlist must not handle them:
 * it would answer their preflight first, without an allowed origin.
 */
export const isMcpPath = (path: string): boolean =>
  /^\/(mcp|oauth|\.well-known\/oauth-[^/]+)(\/|$)/.test(path);
app.use('*', (c, next) => (isMcpPath(c.req.path) ? next() : apiCors(c, next)));

const appVersion = (): string => getEnv('APP_VERSION') ?? '';
app.get('/', (c) =>
  c.json(
    successResponse<ApiInfoResponse>({
      name: 'characterbuilder_api',
      version: appVersion(),
      status: 'healthy',
    })
  )
);
app.get('/health', (c) =>
  c.json(successResponse<HealthResponse>({ status: 'ok', version: appVersion() }))
);
app.get('/health/ready', (c) => c.json(successResponse(healthData())));
app.route('/api/v1', routes);

// The MCP server: /mcp, its OAuth endpoints, and the plugin download. Its tools
// call back into this same app.
app.route('/', mcp.router);
setMcpAppFetch((request, ...rest) => app.fetch(request, ...rest));

app.onError((err, c) => {
  if (err instanceof HttpError) {
    for (const [k, v] of Object.entries(err.headers ?? {})) c.header(k, v);
    return c.json(errorResponse(err.message), err.status as 400);
  }
  log('error', 'unhandled error', {
    requestId: c.get('requestId'),
    error: err instanceof Error ? err.message : String(err),
  });
  return c.json(errorResponse('Internal server error'), 500);
});

app.notFound((c) => c.json(errorResponse('Not found'), 404));
