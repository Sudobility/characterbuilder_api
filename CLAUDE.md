# CLAUDE.md — characterbuilder_api

Hono REST API on the **Bun** runtime (no Node build). Layer 2 of five. Postgres +
Drizzle, Firebase auth, ShapeShyft image generation, consumable credits. Patterns
copied from `screenwriter_api`; the async generation queue is from `music_api`.
Private package, BUSL-1.1 (container image only — never `npm publish`).

## Commands (verified)
- `bun install` — needs a GitHub `read:packages` token; `.npmrc` routes `@sudobility:*` to GitHub Packages.
- `bun run dev` — watch mode on **:8039** (`PORT`). `bun run start` = run once.
- `bun run typecheck` — `tsc --noEmit`.
- `bun run test:unit` — `vitest run`; the included tests are DB-free (no Postgres needed).
- `bun run db:init` — apply schema. Also runs on boot unless `SKIP_DB_INIT=1`.
- No `lint` script. `eslint.config.js` / `.prettierrc` exist for CI but neither tool is installed locally — do not try to run them.

## Shape
- `src/app.ts` — Hono app, CORS, secure headers, error envelope, and the MCP mount (`app.route('/', mcp.router)`). No boot side effects.
- `src/index.ts` — boot: `bootProblems()` (refuses without `DATABASE_URL`), `initDatabase()`, `recoverOrphanedJobs()`, server export (port 8039).
- `src/lib/` — `env-helper`, `log`, `errors` (`HttpError` → envelope), `config`, `health`.
- `src/middleware/` — `auth.ts` (firebase-or-dev `UserPrincipal`; `requireAuth` sets `principal`/`userId`), `request.ts` (request id + logger).
- `src/db/` — lazy postgres.js client + Drizzle; `initDatabase()` is idempotent raw SQL (forward-only `CREATE/ALTER … IF NOT EXISTS`); `schema.ts` mirrors it.
- `src/services/` — `users`, `credits`, `storage` (memory|local), `shapeshyft` (image/LLM transport), `characters`, `generation` (request-facing flow), `jobs` (the async runner), `distribution`, `firebase`, `revenuecat`.
- `src/mcp/` — the MCP server: `index.ts` (service wiring, OAuth store, the login verifier), `tools/` (one `ToolSpec` per route, grouped by route file), `app-fetch.ts`, `coverage.test.ts`, `mcp.db.test.ts`.
- `skills/` — the Claude skills shipped in the plugin download (`GET /mcp/plugin.zip`).
- `src/routes/` — `index` (auth guards + mounting), `me`, `characters`, `generation` (compose/distributions/describe/analyze/generate/sheet/generations/images), `consumables`, `util` (`validate`).

## Rules
- All request/response shapes come from `@sudobility/characterbuilder_types`. Never hand-roll a DTO. Routes validate with `validate(target, schema)` (`routes/util.ts`).
- Services throw `HttpError(status, msg, details?, headers?)` (an explicit HTTP status, not a typed code); `app.onError` renders the canonical `errorResponse(msg)` envelope from `@sudobility/types` with that status. The old typed error-code table / `code→status` map was removed when the response envelope was unified onto `@sudobility/types`' `BaseResponse` (`code`/`details` are no longer on the wire).
- Credits go through `services/credits.ts` only (the single cached `ConsumablesHelper`).
- Prompts are composed with `composePrompt` from the types package (same text as the frontend); the runner prefers a remote LLM compose and falls back to `composePrompt`.
- Keep `schema.ts` and the `initDatabase()` DDL in lockstep; migrations are forward-only ALTERs.
- When you change a ShapeShyft endpoint's payload (input) or response (output) structure, save the latest structures to `schemas/<endpoint-name>.json` (`endpoint_name`, `http_method`, `model`, `input_schema`, `output_schema`; see `schemas/README.md`) in the same change, so the snapshot always matches the live endpoint.

## Generation is ASYNC (not synchronous — this changed)
- A `generations` row IS the job: `status` = pending → running → succeeded|failed.
- `enqueueGeneration`/`enqueueSheet` **reserve** the full credit cost up front (`reserveCredits`, an atomic `balance >= cost` debit; 402 if short), insert a `pending` row, and `startNext()` the self-draining pump.
- One running job per user is guaranteed by a **partial unique index** `generations(user_id) WHERE status='running'` (not app-level checks). A lost promotion race is a harmless no-op.
- The runner casts a fresh FaceSpec per image, composes, renders via ShapeShyft, stores bytes, then **settles**: `releaseCredits` for whatever was reserved but not delivered. 1 credit per delivered image.
- Clients poll `GET /generations/:id`. Reference images are transient (in-memory, keyed by job id) — a job that outlives a restart runs without them; sheet inputs are lost on restart and fail.
- `recoverOrphanedJobs()` at boot fails every stuck `running` row, refunds its reserve, and re-pumps pending work. Idempotency via `idempotencyKey` (unique per user).

## Auth & access
- Every request is a signed-in user, an entity API key (`Bearer cbuilder_...`, product routes only), or an MCP access token (`mcpat_...`, the user who approved it).
- `requireAuth` accepts a Firebase ID token (via `@sudobility/auth_service`, needs `FIREBASE_*`) or, when `AUTH_TEST_MODE=1`, `Bearer dev:<uid>:<email>`.
- Public routes (no auth): `/visual-styles`, `/consumables/products`, `/public/consumables/offerings`, `/consumables/webhook`, and the MCP server's own (`/mcp/info`, `/mcp/plugin.zip`, `/oauth/*`, `/.well-known/oauth-*`; `POST /mcp` answers 401 until signed in).
- The credit catalog is mounted under both `/consumables` and `/public/consumables` because the shared `ConsumablesApiClient` fetches `/api/v1/public/consumables/offerings` by default.

## MCP server (keep in sync with the API)

This API serves its own MCP server at `/mcp` (`@sudobility/mcp_service`), wired
in `src/mcp/index.ts` and mounted on the root app in `src/app.ts`. Each tool
wraps one route and calls it in-process with the caller's credential, so a tool
can never do more than the route allows.

**Whenever a route is added, changed, or removed, update the MCP server in the
same change:**

- New route: add a tool for it in `src/mcp/tools/` (the file named after the
  route file).
- Changed path, parameters, body, or behavior: update the tool's `route`,
  `input`, and `description`.
- Removed route: remove its tool.
- If the change affects how the API is used, update `skills/*/SKILL.md` too;
  those files are what users download from `GET /mcp/plugin.zip`.

`bun run test:unit` enforces this: `src/mcp/coverage.test.ts` fails when a route
has no tool or a tool names a route that no longer exists, and when a tool or an
input field has no description. A route may be listed in that test's `ignore`
only with a comment saying why (today: the RevenueCat webhook).

Other facts:

- Sign-in is OAuth (`/oauth/*`, `/.well-known/oauth-*`): the MCP client sends the
  user to `PUBLIC_APP_URL/oauth/authorize` in the web app, which approves with
  the user's Firebase ID token. The issued access token (`mcpat_...`) is accepted
  by `requireAuth` as that user: `verifyIdToken` in `src/middleware/auth.ts` is
  the one verifier, wrapped with `mcp.wrapVerifyIdToken`. The approval endpoint
  uses the *unwrapped* `verifyLoginToken` (`src/mcp/index.ts`), so an MCP token
  cannot approve new connections; it also refuses anonymous Firebase accounts.
  `src/mcp/` must not import `middleware/auth.ts` (import cycle).
- Entity API keys (`Bearer cbuilder_...`) skip OAuth and are forwarded unchanged
  (`auth.passthrough`), with the limits `requireAuth` already gives them.
- Workspace-scoped tools are built with `entityTool` (`src/mcp/tools/helpers.ts`):
  it adds an optional `entityId` argument and sends it as `X-Entity-Id`.
- Tools that take a spec accept a plain object (the full FaceSpec/animal schema
  is ~30 KB of JSON Schema); `describe_character_spec` returns the real schema.
  The routes still validate.
- `GET /images/:id` returns raw bytes, so `download_image` calls the app
  directly (`getMcpAppFetch`) and returns base64.
- The global CORS allowlist in `app.ts` skips the MCP paths (`isMcpPath`); they
  answer any origin with their own headers.
- OAuth state lives in `mcp_oauth_{clients,requests,tokens}` (public schema),
  created at the end of `initDatabase()` by the package's idempotent DDL. They
  have no Drizzle definition in `schema.ts`: only the package's store reads them.
- `GET /mcp/plugin.zip` zips `skills/` with an MCP config; `GET /mcp/info`
  describes it for the frontend. Set `API_URL` in production so both carry the
  public origin. A container image must contain `skills/` (resolved from
  `process.cwd()`).
- `bun run test:db` includes `src/mcp/mcp.db.test.ts`: the whole flow against
  the local test database.

## Types dependency (non-obvious)
- `@sudobility/characterbuilder_types` is a normal published dependency, BUT `tsconfig.json` `paths` and `vitest.config.ts` alias it to the sibling source `../characterbuilder_types/src/index.ts` when that checkout exists — so typecheck/tests run against local source, not the installed package. Edits to the sibling are picked up without reinstalling.

## Dev notes
- `API_URL` is this API's public origin (MCP OAuth metadata and the plugin download); `PUBLIC_APP_URL` is the CORS origin and the origin of the MCP approval page.
- `STORAGE_DRIVER=memory` (default) keeps bytes in process; `local` writes under `STORAGE_DIR` (`./.storage`). The DB stores only the opaque `storage_key`.
- `/generate` and `/generate/sheet` call `ensureUser(principal)` first, because persisting a generation FKs to `users(id)` (a user may generate before ever calling `GET /me`).
- `POST /consumables/dev-topup` is inert in production unless `AUTH_TEST_MODE=1`.
