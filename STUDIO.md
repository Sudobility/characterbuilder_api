# Costume and sheet studio

Open **Characters → Costumes & sheets** or open it from a saved character. Classic sheet studio keeps the original staged workflow accessible.

## Local build and release

Install dependencies in each checkout. From characterbuilder_app run `node scripts/sync-studio.mjs` to rebuild the local types, client, library and UI in dependency order and synchronize installed package copies. Repeat after reinstalling dependencies. For independent production builds publish these packages in that order, bump consumers and refresh lockfiles before deploying the API and applications. Never assume a registry package already contains the local contract.

Back up the database before production migration. Normal API startup or `bun run db:init` adds characters.upright and the workspace-owned studio_records table. Use the existing persistent storage driver for character portraits. Studio metadata, job checkpoints and PNG assets are stored in PostgreSQL. Plan for backups and growth. Run a single API worker per database for this in-process queue. At startup, interrupted tasks are marked failed and unspent reservations are released. Retrying a failed task reuses completed frames. Do not run concurrent recovery processes.

The provider definitions in schemas/character-wardrobe.json, character-studio.json and character-upscale.json use the same ShapeShyft project credentials as the existing app. Provision these definitions with a vision key and an image-output key before live use. Optional overrides are SHAPESHYFT_WARDROBE_ENDPOINT, SHAPESHYFT_STUDIO_ENDPOINT and SHAPESHYFT_UPSCALE_ENDPOINT. The enlargement endpoint performs a generative detail pass, which can change small features. Select Standard for deterministic interpolation. Final PNG dimensions are set by the compositor.

## Workflow

- Library supports single designs, variations, category collections, themed looks and photo import. Treat generated footwear lift as an estimate. An override of zero is valid. Version edits preserve existing looks. Save a new outfit version to use changed pieces.
- Analysis costs one credit. Review its piece count before extraction. Each generated piece or mannequin costs one credit. Select drafts to keep, or archive them. Repeated slots become reusable sets. Resolve conflicting clothing before rendering.
- A new close-up or dressed sheet costs eight credits. A replacement costs one. The original version remains available. Reference images are used for identity and clothing consistency. Check the result visually, especially garment details and rotations. AI output can vary.
- Export a combined PNG at 4096, 8192 or 16384 pixels across. Standard compositing is free. AI enlargement reserves eight credits and releases unused credits. The app returns combined exports, not standalone direction downloads.
- A group needs at least two members. Assign one outfit per member, then save. Change the configuration name to add another look. Use the newest complete non-archived matching sheet for each member or pin a specific version via the configuration’s optional sheets map keyed by character ID. Before rendering, check the normalized crown and floor on the front view. Auto-detection estimates silhouette bounds and may need manual correction for headwear, shadows, hair or ears. Height is applied from crown to floor. Lineups are composited on white without text.

## Automation

Use list_studio, studio_action, studio_job and studio_image through MCP. The equivalent authenticated REST calls are GET and POST /api/v1/studio, GET /api/v1/studio/jobs/:id and GET /api/v1/studio/images/:id. POST expects an action object inside the action property. The shared studioAction schema is authoritative. Keep the same workspace throughout. Poll until done or failed, then look up the result ID in list_studio. Use an entry's thumb for previews or the image of an export, piece, mannequin or lineup for download.

Example actions (replace IDs):

```json
[
  {"op":"analyze","theme":"Roman merchant, linen in summer"},
  {"op":"import","analysis":"analysis-id"},
  {"op":"mannequin","outfit":"outfit-id"},
  {"op":"sheet","character":"character-id"},
  {"op":"sheet","character":"character-id","head":"head-id","view":"front","outfit":"outfit-id"},
  {"op":"export","sheet":"body-id","width":8192,"method":"standard"},
  {"op":"group","name":"Cast","members":["a","b"],"configurations":[{"name":"Travel","outfits":{"a":"coat-look","b":"suit-look"}}]},
  {"op":"lineup","group":"group-id","configuration":"Travel","order":["b","a"],"width":8192}
]
```

Use only local PostgreSQL for `bun run test:db`. The test fixture stubs provider output. Verify separately with approved live renders before production rollout.
