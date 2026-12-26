/**
 * The root app's `fetch`, handed over once by `app.ts`. Kept in its own module
 * so tools that need the raw response (image bytes) can reach it without
 * importing the service that imports them.
 */
import type { AppFetch } from '@sudobility/mcp_service';

let appFetch: AppFetch | undefined;

/** Called once by `app.ts` with the root app's fetch. */
export function setMcpAppFetch(fetch: AppFetch): void {
  appFetch = fetch;
}

export function getMcpAppFetch(): AppFetch {
  if (!appFetch) throw new Error('MCP: app fetch not set');
  return appFetch;
}
