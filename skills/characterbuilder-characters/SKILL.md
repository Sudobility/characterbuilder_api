---
name: characterbuilder-characters
description: Use when designing, generating, saving, or iterating on characters with CharacterBuilder - turning a description or a photo into a character, rendering portraits, making head/body/clothed turnaround sheets, or managing the saved character library. Trigger on /characterbuilder-characters, "create a character", "design a character for my story", "generate a portrait of", "make a headshot", "make a character sheet", "turnaround sheet", "more variations of this character", "save this face as a character", "turn this photo into a character", "what does my character look like", or "why did my generation fail".
---

# CharacterBuilder Characters

Design characters and render them as portraits and turnaround sheets through
the CharacterBuilder MCP server at `{{MCP_URL}}`.

For workspaces, members, API keys, and buying or redeeming credits, use the
`characterbuilder-workspaces` skill.

## Object model

- **Workspace (entity)**: owns characters, generations, images and a credit
  balance. Every user has a personal one; organizations are shared. Product
  tools take an optional `entityId` (the entity's UUID from `list_entities`);
  omitted, they use the workspace the user used last.
- **Spec**: the structured appearance. For a human it is a FaceSpec (sex, age,
  face shape, eyes, nose, hair, skin...); each animal species (`dog`, `cat`,
  `mouse`, `rat`, `bird`, `snake`, `other`) has its own. Every trait is
  optional. `kind` says which vocabulary applies (`human` by default).
- **Character**: a named, saved spec with `role`, `notes`, and a hero image
  (`previewImageId`). Ids look like `chr_...`.
- **Generation**: one render job (`gen_...`) with a `status` and its `images`.
  `kind` is `face` (portraits) or a sheet stage.
- **Image** (`img_...`): belongs to a generation, and optionally to a
  character. Each image records the fully cast `spec` and `prompt` it was
  rendered from.

Traits a spec leaves unset are **cast** at generation time: drawn at random
from odds steered by `demographics` and by `params.conformity` (the "Look"
level, 0-1). So a sparse spec gives varied faces, and every image comes back
with its own complete spec.

## Workflows

### A new character from a description

1. `get_credit_balance` - generation costs 1 credit per delivered image.
2. Get a spec. Either:
   - `describe_to_spec` with the user's words (costs 1 credit; returns only the
     traits the text implies), or
   - write one by hand after `describe_character_spec` (free), or
   - skip the spec and let casting decide, guided by `demographics`.
3. `generate_images` with `spec`, optional `demographics`, `description`
   (appended to the prompt verbatim), and `params` (`count`, `shot`,
   `expression`, `artStyle` from `list_visual_styles`, `size`, `styleNote`).
   It returns immediately with `status: "pending"`.
4. Poll `get_generation` with the returned id every few seconds until `status`
   is `succeeded` or `failed`. Show the user the images (`url`, or
   `download_image` when pixels are needed).
5. When the user picks one, `create_character` with a `name`, a required `height`,
   that image's `kind` and `spec`, and its id as `previewImageId`. Ask for standing
   height without shoes for humans or sitting height for animals if unknown.
   Use whole centimetres (`{"unit":"cm","value":170}`) or total inches in
   quarter-inch increments (`{"unit":"in","value":67.25}`).

### A character from a photo

`analyze_image_to_spec` (photo as a `data:image/...;base64,` URL; 1 credit)
returns a spec. To render a likeness, pass the photo to `generate_images` as
`referenceImage` with `params.lookalikeLevel` (`low`, `medium`, `high`).

### More images of a saved character

`generate_images` with `characterId` and no `spec` renders the saved spec.
Change `params` for another shot, expression or art style. To vary a specific
image, read it with `get_image_meta` and reuse its `spec` and `params`.
Passing both `characterId` and `spec` renders the given spec and attaches the
images to that character.

### A turnaround sheet

Stages run in order, each from an image the user picked in the previous one:

1. `generate_sheet` `kind: "head-sheet"` with `sourceImageId` (a headshot) or
   `referenceImage` (an uploaded one), never both. Eight head directions.
2. `generate_sheet` `kind: "body-sheet"` with `sourceImageId` = a head-sheet
   image, and optional `body` (height, weight, shape, muscle). Three views.
3. `generate_sheet` `kind: "clothed-sheet"` with `sourceImageId` = a body-sheet
   image and `wardrobe.description`. Three views.

Poll each with `get_generation`. A head sheet reserves 8 credits, the others 3.

### Checking what a prompt will be

`compose_prompt` returns the prompt for a `characterId` or a `spec` (exactly
one), free, without rendering.

### Library upkeep

`list_characters`, `get_character`, `update_character` (a `spec` replaces the
whole spec), `list_character_images`, `update_character_image_note`,
`remove_character_image` (detaches, keeps the image), `delete_character`
(permanent). `list_generations` is the job history.

## Gotchas

- Generation is asynchronous. `generate_images` and `generate_sheet` never
  return finished images; always poll `get_generation`.
- Credits are reserved up front and settled to what was delivered. A `402`
  means the balance is short: say so and point to the workspaces skill.
- One job runs at a time per user; more are queued, so a `pending` job may
  simply be waiting.
- Pass an `idempotencyKey` when retrying a request that may have gone
  through, so it is not charged twice.
- A failed job has `status: "failed"` and an `error`; its reserved credits are
  refunded. Reference images are held in memory only, so a job interrupted by a
  server restart can fail and must be started again.
- `params.preservePhotoHairstyle` and `params.requestedHairstyle` exclude each
  other, both are humans only, and the first needs a reference photo.
- A spec with a value outside the catalog is rejected with 400. Use
  `describe_character_spec` rather than guessing values.
- Images are private to the workspace. An image `url` needs the user's
  credential, so it cannot be handed to someone else as a public link.
- Setting a character's `name` to null hides it from the list without deleting
  it.

## MCP server used

The CharacterBuilder MCP server at `{{MCP_URL}}`, served by the CharacterBuilder
API itself. Nothing runs locally. On first use the client opens a browser page
where the user signs in to CharacterBuilder and approves the connection; after
that the tools act as that user.

If the tools are missing, the server is not connected: ask the user to enable
the CharacterBuilder plugin, or to add `{{MCP_URL}}` as an HTTP MCP server, and
stop.

## Costume and sheet studio

Use list_studio for saved pieces, outfits, sheets and groups. Use studio_action with an action object and poll studio_job to completion. Use studio_image for thumbnails and combined PNGs. Before spending credits show the user the cost. For a reference or theme use analyze followed by import with the analysis ID. Split repeated categories into reusable sets automatically. Keep each optional slot empty unless requested. Resolve conflicts with the user, and use mannequin for incomplete outfits. Submit sheet with character only for a close-up or add outfit for a dressed turnaround. Use export for the combined image. Require a complete matching eight-view body sheet before lineup. Save named group configurations using character IDs as keys and outfit IDs as values. The group order can be overridden using the lineup order array.
