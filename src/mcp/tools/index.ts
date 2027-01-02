/**
 * Every MCP tool, one per route, grouped by the route file it wraps.
 * KEEP IN SYNC WITH THE ROUTES: `src/mcp/coverage.test.ts` fails when a route
 * has no tool or a tool names a route that is gone.
 */
import type { ToolSpec } from '@sudobility/mcp_service';
import { characterTools } from './characters';
import { consumableTools } from './consumables';
import { entityTools } from './entities';
import { generationTools } from './generation';
import { specDocTools } from './spec-docs';
import { studioTools } from './studio';
import { systemTools } from './system';

export const allTools: ToolSpec[] = [
  ...entityTools,
  ...characterTools,
  ...specDocTools,
  ...generationTools,
  ...consumableTools,
  ...systemTools,
  ...studioTools,
];
