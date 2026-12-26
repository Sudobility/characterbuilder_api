import { defineConfig } from 'vitest/config';

// DB-backed suites only. Run with `bun run test:db` against a LOCAL Postgres
// (the suites create/point at a local test database). Kept separate from the
// default config so plain `bun test` / CI never needs — or touches — a database.
// Match the deployed API's dependency resolution so stale published schemas
// cannot silently strip fields that work only with the sibling source checkout.
export default defineConfig({
  test: {
    include: ['src/**/*.db.test.ts'],
    environment: 'node',
    testTimeout: 30000,
    fileParallelism: false,
    server: {
      deps: {
        inline: [
          /@sudobility\/consumables_service/,
          /@sudobility\/entity_service/,
          /@sudobility\/mcp_service/,
        ],
      },
    },
  },
});
