# ShapeShyft endpoint schemas

These files capture the input and output schemas of the ten endpoints in the live `characterbuilder` project as of 2026-12-22. Each file records the endpoint name, HTTP method, and model. A null output schema means the endpoint returns media without a structured JSON output schema.

When an endpoint schema changes, update its JSON file in the same change so Git shows what changed. The files are snapshots and are safe to diff against the live project.

The analyzer's previous schema is in [history](history/character-analyze.before-2026-12-22.json). It declared only hairstyle details and facial accessories. The current schema declares 124 observable attributes, including hair color. The analyzer is instructed to omit traits it cannot see.

The new character-wardrobe, character-studio and character-upscale definitions are deployable studio contracts. See [Studio setup](../STUDIO.md).
