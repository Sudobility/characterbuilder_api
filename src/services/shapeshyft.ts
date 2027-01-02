/**
 * ShapeShyft image transport. One POST to `${SHAPESHYFT_ENDPOINT_URL}/<endpoint>`
 * with `SHAPESHYFT_API_KEY` as a bearer token; the provider key and the image
 * model live on the ShapeShyft endpoint, never here. Adapted from
 * screenwriter_api's `services/ai/transport.ts` + `image-output.ts`.
 */
import {
  ANIMAL_STYLE_KEYS,
  BODY_VIEWS,
  formatHeight,
  heightLabel,
  FACE_FEATURE_VALUES,
  HEAD_DIRECTIONS,
  SKIN_MARKS,
  WRINKLE_AREAS,
  animalFeatureValues,
  faceDistributionsSchema,
  faceSpecSchema,
  sanitizeAnimalSpec,
  sanitizeFaceSpec,
  visualStyleById,
  type AnimalDemographics,
  type AnimalSpecies,
  type BodySpec,
  type Demographics,
  type FaceDistributions,
  type FaceSpec,
  type HeadSheetTraits,
  type SheetKind,
  type WardrobeSpec,
} from '@sudobility/characterbuilder_types';
import { getEnv, shapeShyftConfigured } from '../lib/env-helper';
import { HttpError } from '../lib/errors';
import { log } from '../lib/log';

/**
 * Enum traits that are legitimately ABSENT in some coherent specs, so completeness
 * must not require them: facial-hair density/colour have no meaning on a
 * clean-shaven face, and an asymmetry feature is only named when the face is
 * asymmetric. The caster drops these in exactly those cases.
 */
const CONDITIONAL_TRAIT_KEYS = new Set([
  'facialHairDensity',
  'facialHairColor',
  'asymmetryFeature',
]);

/** Every enum trait the complete spec must carry before it may reach ShapeShyft. */
const REQUIRED_TRAIT_KEYS = Object.keys(FACE_FEATURE_VALUES).filter(
  (k) => !CONDITIONAL_TRAIT_KEYS.has(k)
);

/**
 * The hard completeness gate (requirement R3): a spec sent to ShapeShyft MUST
 * have every enum trait set. ShapeShyft's platform does not validate request
 * input against an endpoint's input_schema, so this is where "all traits
 * required" is actually enforced — the last characterbuilder-controlled point
 * before the call. A missing trait is a caster bug and fails loudly rather than
 * silently letting the model free-choose (which is what causes the sameness).
 */
export function assertCompleteSpec(traits: FaceSpec): void {
  const missing = REQUIRED_TRAIT_KEYS.filter(
    (k) => (traits as Record<string, unknown>)[k] == null
  );
  if (missing.length > 0) {
    throw new HttpError(502,
      `Incomplete FaceSpec sent to ShapeShyft — missing ${missing.length} trait(s): ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? '…' : ''}`
    );
  }
}

interface ShapeShyftMedia {
  type: string;
  mimeType: string;
  data: string;
}
interface ShapeShyftBody {
  success?: boolean;
  error?: string;
  details?: {
    code?: unknown;
    request_id?: unknown;
    moderation_details?: { moderation_stage?: unknown };
  };
  data?: { output?: unknown; generated_media?: ShapeShyftMedia[] };
  output?: unknown;
  generated_media?: ShapeShyftMedia[];
}

function imageResponseError(endpoint: string, status: number, body: ShapeShyftBody): HttpError {
  const message = body.error ?? `HTTP ${status}`;
  const code = body.details?.code;
  const moderationBlocked =
    code === 'moderation_blocked' ||
    code === 'content_policy_violation' ||
    /\b(?:moderation[_ ]blocked|content[ _]policy|safety system|content filters?|refused to generate|refused this (?:prompt|request))\b/i.test(message);
  if (!moderationBlocked) return new HttpError(502, `ShapeShyft ${endpoint} failed: ${message}`);

  const stage = body.details?.moderation_details?.moderation_stage;
  const requestId = body.details?.request_id;
  log('warn', '[image] provider moderation blocked request', {
    endpoint,
    upstreamStatus: status,
    ...(code === 'moderation_blocked' || code === 'content_policy_violation' ? { code } : {}),
    ...(stage === 'input' || stage === 'output' ? { stage } : {}),
    ...(typeof requestId === 'string' && /^req_[a-z0-9]+$/i.test(requestId) ? { requestId } : {}),
  });
  if (stage === 'output') return new HttpError(422, 'The image provider did not release the generated image.');
  return new HttpError(422, 'The image provider declined this request. Review the reference photo and requested edits.');
}

export interface GeneratedBytes {
  bytes: Uint8Array;
  mimeType: string;
}

const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const isBase64 = (s: string) => /^[A-Za-z0-9+/]+={0,2}$/.test(s);
const isValidPng = (b: Buffer) =>
  b.length >= 100 &&
  b.length <= 25 * 1024 * 1024 &&
  b.subarray(0, 8).equals(PNG_MAGIC);

function endpointName(): string {
  return getEnv('SHAPESHYFT_IMAGE_ENDPOINT', 'character-image')!;
}

function promptEndpointName(): string {
  return getEnv('SHAPESHYFT_PROMPT_ENDPOINT', 'character-prompt')!;
}

function distributionEndpointName(): string {
  return getEnv('SHAPESHYFT_DISTRIBUTION_ENDPOINT', 'character-distribution')!;
}

function describeEndpointName(): string {
  return getEnv('SHAPESHYFT_DESCRIBE_ENDPOINT', 'character-describe')!;
}

function analyzeEndpointName(): string {
  return getEnv('SHAPESHYFT_ANALYZE_ENDPOINT', 'character-analyze')!;
}

function attractiveEndpointName(): string {
  return getEnv('SHAPESHYFT_ATTRACTIVE_ENDPOINT', 'character-attractive')!;
}

/* ───────────────────────────── Animal endpoints ───────────────────────────── */

export function animalImageEndpointName(): string {
  return getEnv('SHAPESHYFT_ANIMAL_IMAGE_ENDPOINT', 'animal-image')!;
}
function animalPromptEndpointName(): string {
  return getEnv('SHAPESHYFT_ANIMAL_PROMPT_ENDPOINT', 'animal-prompt')!;
}
function animalDescribeEndpointName(): string {
  return getEnv('SHAPESHYFT_ANIMAL_DESCRIBE_ENDPOINT', 'animal-describe')!;
}
function animalAnalyzeEndpointName(): string {
  return getEnv('SHAPESHYFT_ANIMAL_ANALYZE_ENDPOINT', 'animal-analyze')!;
}

/** The ShapeShyft endpoint for an animal sheet stage (env-overridable). */
export function animalSheetEndpointName(kind: SheetKind): string {
  switch (kind) {
    case 'head-sheet':
      return getEnv('SHAPESHYFT_ANIMAL_HEAD_SHEET_ENDPOINT', 'animal-head-sheet')!;
    case 'body-sheet':
      return getEnv('SHAPESHYFT_ANIMAL_BODY_SHEET_ENDPOINT', 'animal-body-sheet')!;
    case 'clothed-sheet':
      return getEnv(
        'SHAPESHYFT_ANIMAL_CLOTHED_SHEET_ENDPOINT',
        'animal-clothed-sheet'
      )!;
  }
}

/** The ShapeShyft endpoint for a given sheet stage (env-overridable per stage). */
export function sheetEndpointName(kind: SheetKind): string {
  switch (kind) {
    case 'head-sheet':
      return getEnv('SHAPESHYFT_HEAD_SHEET_ENDPOINT', 'head-sheet')!;
    case 'body-sheet':
      return getEnv('SHAPESHYFT_BODY_SHEET_ENDPOINT', 'body-sheet')!;
    case 'clothed-sheet':
      return getEnv('SHAPESHYFT_CLOTHED_SHEET_ENDPOINT', 'clothed-sheet')!;
  }
}

function timeoutMs(): number {
  const n = parseInt(getEnv('SHAPESHYFT_TIMEOUT_MS', '240000')!, 10);
  return Number.isFinite(n) && n > 0 ? n : 240000;
}

/**
 * Compose -> POST -> validated PNG bytes. `prompt` is the composed FaceSpec
 * prompt; `referenceImage` is an optional `data:image/...;base64,...` string.
 */
export async function generateImage(
  prompt: string,
  referenceImage?: string,
  extraReferenceImages?: string[],
  endpoint?: string,
  hairstyleReference?: string
): Promise<GeneratedBytes> {
  const base = getEnv('SHAPESHYFT_ENDPOINT_URL');
  const key = getEnv('SHAPESHYFT_API_KEY');
  if (!base || !key || !shapeShyftConfigured()) {
    throw new HttpError(503,
      'Image generation is not configured (SHAPESHYFT_ENDPOINT_URL / SHAPESHYFT_API_KEY unset)'
    );
  }
  const name = endpoint ?? endpointName();
  const url = `${base.replace(/\/+$/, '')}/${name}`;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs());
  const started = Date.now();

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        prompt,
        ...(referenceImage ? { referenceImage } : {}),
        // Extra reference images (e.g. clothing) — the engine auto-detects these
        // data URLs as additional media for the model.
        ...(extraReferenceImages?.length
          ? { referenceImages: extraReferenceImages }
          : {}),
        ...(hairstyleReference ? { hairstyleReference } : {}),
      }),
      signal: controller.signal,
    });
  } catch {
    if (timedOut)
      throw new HttpError(502,
        `Image request exceeded the ${Math.round(timeoutMs() / 1000)}s timeout`
      );
    throw new HttpError(503, 'Image provider is unreachable');
  } finally {
    clearTimeout(timer);
  }

  let body: ShapeShyftBody;
  try {
    body = (await response.json()) as ShapeShyftBody;
  } catch {
    throw new HttpError(502,
      `ShapeShyft ${name} returned a non-JSON body (HTTP ${response.status})`
    );
  }
  if (!response.ok || body.success === false) {
    throw imageResponseError(name, response.status, body);
  }

  const payload = body.data ?? body;
  const media = payload.generated_media?.find(
    (m) => m.type === 'image' && isBase64(m.data)
  );
  if (!media)
    throw new HttpError(502, 'The image endpoint returned no image');
  const bytes = Buffer.from(media.data, 'base64');
  if (!isValidPng(bytes))
    throw new HttpError(502, 'The image endpoint returned invalid PNG data');

  log('info', '[image] generated', { endpoint: name, ms: Date.now() - started });
  return { bytes, mimeType: 'image/png' };
}

/**
 * Sheet transport: one POST returns the WHOLE sheet (e.g. 8 head directions) as
 * multiple PNGs in `generated_media`. Same bearer transport and validation as
 * `generateImage`, but every valid image is returned (not just the first). The
 * stage's endpoint and `referenceImage` (the selected prior image) do the
 * conditioning; `prompt` describes the stage.
 */
export async function generateSheet(
  prompt: string,
  referenceImage: string,
  endpoint: string
): Promise<GeneratedBytes[]> {
  const base = getEnv('SHAPESHYFT_ENDPOINT_URL');
  const key = getEnv('SHAPESHYFT_API_KEY');
  if (!base || !key || !shapeShyftConfigured()) {
    throw new HttpError(503,
      'Image generation is not configured (SHAPESHYFT_ENDPOINT_URL / SHAPESHYFT_API_KEY unset)'
    );
  }
  const url = `${base.replace(/\/+$/, '')}/${endpoint}`;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs());
  const started = Date.now();

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ prompt, referenceImage }),
      signal: controller.signal,
    });
  } catch {
    if (timedOut)
      throw new HttpError(502,
        `Sheet request exceeded the ${Math.round(timeoutMs() / 1000)}s timeout`
      );
    throw new HttpError(503, 'Image provider is unreachable');
  } finally {
    clearTimeout(timer);
  }

  let body: ShapeShyftBody;
  try {
    body = (await response.json()) as ShapeShyftBody;
  } catch {
    throw new HttpError(502,
      `ShapeShyft ${endpoint} returned a non-JSON body (HTTP ${response.status})`
    );
  }
  if (!response.ok || body.success === false) {
    throw imageResponseError(endpoint, response.status, body);
  }

  const payload = body.data ?? body;
  const media = payload.generated_media ?? [];
  const images: GeneratedBytes[] = [];
  for (const m of media) {
    if (m.type !== 'image' || !isBase64(m.data)) continue;
    const bytes = Buffer.from(m.data, 'base64');
    if (isValidPng(bytes)) images.push({ bytes, mimeType: 'image/png' });
  }
  if (images.length === 0)
    throw new HttpError(502, `The ${endpoint} endpoint returned no images`);

  log('info', '[sheet] generated', {
    endpoint,
    images: images.length,
    ms: Date.now() - started,
  });
  return images;
}

/**
 * The prose prompt for a sheet stage. The provider also gets the selected prior
 * image as `referenceImage`, which carries the identity; this text says what
 * views to render and folds in the stage's extra inputs.
 */
export function composeSheetPrompt(
  kind: SheetKind,
  input: { characterKind?: string; traits?: HeadSheetTraits; body?: BodySpec; wardrobe?: WardrobeSpec }
): string {
  if (kind === 'head-sheet') {
    const t = input.traits ?? {};
    const parts = [
      `A character turnaround head sheet showing the SAME head from eight directions: ${HEAD_DIRECTIONS.join(', ')}.`,
      'Keep the face and identity consistent with the reference image across every view; neutral expression, even studio lighting, plain background.',
    ];
    if (t.hairFullness && t.hairFullness !== 'auto')
      parts.push(`Hair fullness: ${t.hairFullness.replace(/-/g, ' ')}.`);
    if (t.marksBehindHead?.trim())
      parts.push(`Back/sides of the head: ${t.marksBehindHead.trim()}.`);
    if (t.note?.trim()) parts.push(t.note.trim());
    return parts.join(' ');
  }
  if (kind === 'body-sheet') {
    const b = input.body ?? {};
    const parts = [
      input.characterKind && input.characterKind !== 'human'
        ? `A full-body character sheet of the SAME animal as the reference, sitting naturally, shown from ${BODY_VIEWS.join(', ')}.`
        : `A full-body character sheet of the SAME person as the reference, shown from ${BODY_VIEWS.join(', ')}, standing in plain neutral underwear so the body shape is clear.`,
      'Keep the head and identity consistent with the reference; even studio lighting, plain background.',
    ];
    const height = b.height ?? (b.heightCm ? { unit: 'cm' as const, value: b.heightCm } : undefined);
    if (height) parts.push(`${heightLabel(input.characterKind ?? 'human')}: ${formatHeight(height)}.`);
    if (b.weightKg) parts.push(`Weight about ${b.weightKg} kg.`);
    if (b.bodyShape && b.bodyShape !== 'auto') parts.push(`Body shape: ${b.bodyShape}.`);
    if (b.muscle && b.muscle !== 'auto')
      parts.push(`Muscularity: ${b.muscle.replace(/-/g, ' ')}.`);
    if (b.note?.trim()) parts.push(b.note.trim());
    return parts.join(' ');
  }
  // clothed-sheet
  const w = input.wardrobe;
  const parts = [
    `A full-body character sheet of the SAME person and body as the reference, shown from ${BODY_VIEWS.join(', ')}, fully clothed.`,
    `Outfit: ${w?.description ?? 'everyday clothing'}.`,
  ];
  if (w?.style?.trim()) parts.push(`Style: ${w.style.trim()}.`);
  parts.push('Keep the body and identity consistent with the reference; even studio lighting, plain background.');
  return parts.join(' ');
}

/**
 * Stage 1 of the two-stage pipeline: send the COMPLETE cast FaceSpec to the
 * `character-prompt` text endpoint and get back a polished prose prompt. The
 * runner falls back to the local `composePrompt` if this throws (endpoint
 * unconfigured or failing), so generation never hard-depends on it.
 */
export async function composeRemote(
  traits: FaceSpec,
  shot?: string,
  expression?: string,
  artStyle?: string
): Promise<string> {
  assertCompleteSpec(traits);
  // An exact `ageYears` wins over the coarse `ageBand`: sending both lets the
  // prompt model average a conflicting signal (e.g. a 60-year-old still described
  // as "in their twenties"), so drop the band when a concrete age is given.
  let promptTraits: FaceSpec = traits;
  if (traits.ageYears != null && traits.ageBand != null) {
    promptTraits = { ...traits };
    delete promptTraits.ageBand;
  }
  const base = getEnv('SHAPESHYFT_ENDPOINT_URL');
  const key = getEnv('SHAPESHYFT_API_KEY');
  if (!base || !key || !shapeShyftConfigured()) {
    throw new HttpError(503, 'Prompt endpoint is not configured');
  }
  const name = promptEndpointName();
  const url = `${base.replace(/\/+$/, '')}/${name}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs());
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ traits: promptTraits, shot, expression, artStyle: visualStyleById(artStyle ?? 'naturalistic') }),
      signal: controller.signal,
    });
    const body = (await response.json()) as ShapeShyftBody;
    if (!response.ok || body.success === false) {
      throw new HttpError(502,
        `ShapeShyft ${name} failed: ${body.error ?? `HTTP ${response.status}`}`
      );
    }
    const output = (body.data?.output ?? body.output) as
      | { prompt?: unknown }
      | undefined;
    const prompt = output?.prompt;
    if (typeof prompt !== 'string' || prompt.trim().length === 0) {
      throw new HttpError(502, `${name} returned no prompt`);
    }
    return prompt;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The hybrid's LLM half (requirement A): ask the `character-distribution`
 * endpoint to shift per-trait odds for a named sub-population / health nuance
 * that the static tables only know at the broad-ancestry level. Returns
 * per-trait probability OVERRIDES (sanitized to known traits + allowed values);
 * `{}` when the model declines or returns nothing usable. Throws only when the
 * endpoint is unconfigured/unreachable, so callers can fall back to the static base.
 */
export async function refineDistributionsRemote(
  demo: Demographics
): Promise<FaceDistributions> {
  const base = getEnv('SHAPESHYFT_ENDPOINT_URL');
  const key = getEnv('SHAPESHYFT_API_KEY');
  if (!base || !key || !shapeShyftConfigured()) {
    throw new HttpError(503, 'Distribution endpoint is not configured');
  }
  const name = distributionEndpointName();
  const url = `${base.replace(/\/+$/, '')}/${name}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs());
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ demographics: demo, vocabulary: FACE_FEATURE_VALUES }),
      signal: controller.signal,
    });
    const body = (await response.json()) as ShapeShyftBody;
    if (!response.ok || body.success === false) {
      throw new HttpError(502,
        `ShapeShyft ${name} failed: ${body.error ?? `HTTP ${response.status}`}`
      );
    }
    const output = (body.data?.output ?? body.output) as
      | { distributions?: unknown }
      | undefined;
    const parsed = faceDistributionsSchema.safeParse(output?.distributions ?? {});
    if (!parsed.success) return {};
    // Keep only real traits + their allowed values, so a stray key/value from
    // the model can never make the caster pick something invalid.
    const clean: Record<string, Record<string, number>> = {};
    for (const [trait, dist] of Object.entries(parsed.data)) {
      const allowed = FACE_FEATURE_VALUES[trait as keyof typeof FACE_FEATURE_VALUES] as
        | readonly string[]
        | undefined;
      if (!allowed) continue;
      const entries = Object.entries(dist).filter(
        ([v, p]) => allowed.includes(v) && p > 0
      );
      if (entries.length > 0) clean[trait] = Object.fromEntries(entries);
    }
    return clean as FaceDistributions;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The "Look" half: ask the `character-attractive` endpoint for per-trait odds among
 * GOOD-LOOKING people of the demographic (full hair, clear even skin, symmetry,
 * defined features, bright teeth, age-appropriate…). Returns per-trait probability
 * maps (sanitized to known traits + allowed values); `{}` when the model returns
 * nothing usable. Throws only when the endpoint is unconfigured/unreachable, so
 * callers can fall back to the population mode.
 */
export async function attractiveDistributionsRemote(
  demo: Demographics
): Promise<FaceDistributions> {
  const base = getEnv('SHAPESHYFT_ENDPOINT_URL');
  const key = getEnv('SHAPESHYFT_API_KEY');
  if (!base || !key || !shapeShyftConfigured()) {
    throw new HttpError(503, 'Attractiveness endpoint is not configured');
  }
  const name = attractiveEndpointName();
  const url = `${base.replace(/\/+$/, '')}/${name}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs());
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ demographics: demo, vocabulary: FACE_FEATURE_VALUES }),
      signal: controller.signal,
    });
    const body = (await response.json()) as ShapeShyftBody;
    if (!response.ok || body.success === false) {
      throw new HttpError(502,
        `ShapeShyft ${name} failed: ${body.error ?? `HTTP ${response.status}`}`
      );
    }
    const output = (body.data?.output ?? body.output) as
      | { distributions?: unknown }
      | undefined;
    const parsed = faceDistributionsSchema.safeParse(output?.distributions ?? {});
    if (!parsed.success) return {};
    const clean: Record<string, Record<string, number>> = {};
    for (const [trait, dist] of Object.entries(parsed.data)) {
      const allowed = FACE_FEATURE_VALUES[trait as keyof typeof FACE_FEATURE_VALUES] as
        | readonly string[]
        | undefined;
      if (!allowed) continue;
      const entries = Object.entries(dist).filter(
        ([v, p]) => allowed.includes(v) && p > 0
      );
      if (entries.length > 0) clean[trait] = Object.fromEntries(entries);
    }
    return clean as FaceDistributions;
  } finally {
    clearTimeout(timer);
  }
}

/* ──────────────────────── Animal structured + image calls ─────────────────── */

// Staging keys (never cast) plus `secondaryColor`, which a species `constrain`
// drops for a solid-patterned animal — so neither is required by the gate.
const ANIMAL_CONDITIONAL_KEYS = new Set<string>([
  ...ANIMAL_STYLE_KEYS,
  'secondaryColor',
]);

/**
 * Completeness gate for an animal spec (the animal analog of
 * {@link assertCompleteSpec}): every identity feature of the species must be set
 * before the spec reaches ShapeShyft. Staging keys (pose/expression/accessory)
 * are exempt — generation params drive them.
 */
export function assertCompleteAnimalSpec(
  species: AnimalSpecies,
  spec: Record<string, unknown>
): void {
  const required = Object.keys(animalFeatureValues(species)).filter(
    (k) => !ANIMAL_CONDITIONAL_KEYS.has(k)
  );
  const missing = required.filter((k) => spec[k] == null);
  if (missing.length > 0) {
    throw new HttpError(
      502,
      `Incomplete ${species} spec sent to ShapeShyft — missing ${missing.length} trait(s): ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? '…' : ''}`
    );
  }
}

/** Low-level structured POST: returns `body.data.output ?? body.output` (unknown). */
export async function postStructured(name: string, payload: unknown): Promise<unknown> {
  const base = getEnv('SHAPESHYFT_ENDPOINT_URL');
  const key = getEnv('SHAPESHYFT_API_KEY');
  if (!base || !key || !shapeShyftConfigured()) {
    throw new HttpError(503, `ShapeShyft endpoint ${name} is not configured`);
  }
  const url = `${base.replace(/\/+$/, '')}/${name}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs());
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const body = (await response.json()) as ShapeShyftBody;
    if (!response.ok || body.success === false) {
      throw new HttpError(
        502,
        `ShapeShyft ${name} failed: ${body.error ?? `HTTP ${response.status}`}`
      );
    }
    return body.data?.output ?? body.output;
  } finally {
    clearTimeout(timer);
  }
}

/** Animal stage-1 prompt writer (runner falls back to local composeAnimalPrompt). */
export async function composeAnimalRemote(
  species: AnimalSpecies,
  spec: Record<string, unknown>,
  params?: { shot?: string; expression?: string; artStyle?: string }
): Promise<string> {
  assertCompleteAnimalSpec(species, spec);
  const output = (await postStructured(animalPromptEndpointName(), {
    species,
    traits: spec,
    shot: params?.shot,
    expression: params?.expression,
    artStyle: visualStyleById(params?.artStyle ?? 'naturalistic'),
  })) as { prompt?: unknown } | undefined;
  const prompt = output?.prompt;
  if (typeof prompt !== 'string' || prompt.trim().length === 0)
    throw new HttpError(502, `${animalPromptEndpointName()} returned no prompt`);
  return prompt;
}

/** Free-text → partial animal spec via the `animal-describe` endpoint. */
export async function describeAnimalToSpecRemote(
  species: AnimalSpecies,
  description: string,
  demo?: AnimalDemographics
): Promise<Record<string, unknown>> {
  const output = (await postStructured(animalDescribeEndpointName(), {
    species,
    description,
    demographics: demo,
    vocabulary: animalFeatureValues(species),
  })) as { spec?: unknown } | undefined;
  return sanitizeAnimalSpec(species, output?.spec ?? {});
}

/** Photo → partial animal spec via the `animal-analyze` (vision) endpoint. */
export async function analyzeAnimalImageRemote(
  species: AnimalSpecies,
  image: string,
  demo?: AnimalDemographics
): Promise<Record<string, unknown>> {
  const output = (await postStructured(animalAnalyzeEndpointName(), {
    species,
    image,
    demographics: demo,
    vocabulary: animalFeatureValues(species),
  })) as { spec?: unknown } | undefined;
  return sanitizeAnimalSpec(species, output?.spec ?? {});
}

/** Render an animal image (reuses the validated image transport, animal endpoint). */
export async function generateAnimalImage(
  prompt: string,
  referenceImage?: string,
  extraReferenceImages?: string[]
): Promise<GeneratedBytes> {
  return generateImage(
    prompt,
    referenceImage,
    extraReferenceImages,
    animalImageEndpointName()
  );
}

/**
 * Describe-to-spec: send a free-text description (plus the trait vocabulary and any
 * demographics) to the `character-describe` LLM endpoint and get back a PARTIAL
 * FaceSpec — the structured traits the prose implies. The output is sanitized to
 * known traits + allowed values, so a stray key/value from the model can never
 * produce an invalid spec. Throws only when the endpoint is unconfigured/unreachable.
 */
export async function describeToSpecRemote(
  description: string,
  demo?: Demographics
): Promise<FaceSpec> {
  const base = getEnv('SHAPESHYFT_ENDPOINT_URL');
  const key = getEnv('SHAPESHYFT_API_KEY');
  if (!base || !key || !shapeShyftConfigured()) {
    throw new HttpError(503, 'Describe endpoint is not configured');
  }
  const name = describeEndpointName();
  const url = `${base.replace(/\/+$/, '')}/${name}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs());
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        description,
        demographics: demo,
        vocabulary: FACE_FEATURE_VALUES,
      }),
      signal: controller.signal,
    });
    const body = (await response.json()) as ShapeShyftBody;
    if (!response.ok || body.success === false) {
      throw new HttpError(502,
        `ShapeShyft ${name} failed: ${body.error ?? `HTTP ${response.status}`}`
      );
    }
    const output = (body.data?.output ?? body.output) as
      | { spec?: unknown }
      | undefined;
    return sanitizeFaceSpec(output?.spec ?? {});
  } finally {
    clearTimeout(timer);
  }
}

// A single uncalibrated photo cannot establish exact age, ancestry or millimeters.
const nonObservableFaceFields = new Set([
  'ageYears', 'ancestry', 'ancestryNote', 'head3d', 'mouthWidthMm',
  'upperVermilionHeightMm', 'lowerVermilionHeightMm', 'philtrumLengthMm',
]);
const photoFaceAttributes = [...new Set([
  'hairStyleDetails',
  'facialAccessories',
  ...Object.keys(faceSpecSchema.shape).filter((key) => !nonObservableFaceFields.has(key)),
])];
const photoFaceAttributeSet = new Set(photoFaceAttributes);
const photoFaceVocabulary = {
  ...Object.fromEntries(
    Object.entries(FACE_FEATURE_VALUES).filter(([key]) => photoFaceAttributeSet.has(key))
  ),
  skinMarks: SKIN_MARKS,
  wrinkleAreas: WRINKLE_AREAS,
};

export function facePhotoAnalysisInput(image: string, demographics?: Demographics) {
  return { image, demographics, attributes: photoFaceAttributes, vocabulary: photoFaceVocabulary };
}

export function sanitizePhotoFaceSpec(raw: unknown): FaceSpec {
  return Object.fromEntries(
    Object.entries(sanitizeFaceSpec(raw)).filter(([key]) => photoFaceAttributeSet.has(key))
  ) as FaceSpec;
}

/** Read the requested, visible attributes from a photo into a partial FaceSpec. */
export async function analyzeImageRemote(
  image: string,
  demo?: Demographics
): Promise<FaceSpec> {
  const output = (await postStructured(
    analyzeEndpointName(),
    facePhotoAnalysisInput(image, demo)
  )) as { spec?: unknown } | undefined;
  return sanitizePhotoFaceSpec(output?.spec);
}
