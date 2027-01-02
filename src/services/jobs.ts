/**
 * Async generation jobs. A `generations` row IS the job (its status —
 * pending|running|succeeded|failed — is already job-shaped). Pattern copied from
 * music_api's `services/jobs`, slimmed to poll-only (no live websocket layer):
 *
 *  - enqueue:  reserve N credits up front (402 if short), insert a `pending` row,
 *              kick the self-draining pump.
 *  - promote:  flip the user's oldest `pending` row to `running`; a partial
 *              UNIQUE INDEX on (user_id) WHERE status='running' is the real
 *              one-running-per-user guarantee, so a lost race is just a no-op.
 *  - run:      cast a fresh coherent FaceSpec PER image (ephemeral variety),
 *              compose, render, store; settle credits (release the undelivered
 *              remainder); finish; then promote the user's next job.
 *  - recover:  at boot, fail every orphaned `running` row, release its reserve,
 *              and re-pump stranded `pending` work.
 *
 * `referenceImage` is a large transient input kept in memory (not persisted); a
 * job that outlives a restart simply runs without it.
 */
import { and, asc, eq } from 'drizzle-orm';
import {
  HAIRSTYLE_CATALOG,
  LOOKALIKE_PROFILES,
  LOOKALIKE_PROMPT_START,
  SHEET_EXPECTED_COUNT,
  SHEET_ROLES,
  castAnimalSpec,
  castFaceSpec,
  composeAnimalPrompt,
  resolveDemographics,
  composePrompt,
  composeLipClause,
  composeEyeOpeningClause,
  generationParamsSchema,
  formatHeight,
  heightLabel,
  type CharacterHeight,
  hashSeed,
  isAnimalKind,
  makeId,
  visualStyleById,
  type AnimalDemographics,
  type AnimalSpecies,
  type BodySpec,
  type CharacterKind,
  type CharacterSpec,
  type Demographics,
  type FaceSpec,
  type HeadSheetTraits,
  type SheetKind,
  type SheetRequest,
  type WardrobeSpec,
} from '@sudobility/characterbuilder_types';
import { generationImages, generations, getDb } from '../db';
import { HttpError } from '../lib/errors';
import { log } from '../lib/log';
import { portraitParamsSchema, type PortraitRequest } from '../lib/portrait-request';
import { releaseCredits, reserveCredits } from './credits';
import { personalEntityId } from './entities';
import { getStorage } from './storage';
import {
  animalImageEndpointName,
  assertCompleteAnimalSpec,
  assertCompleteSpec,
  composeAnimalRemote,
  composeRemote,
  composeSheetPrompt,
  generateImage,
  generateSheet,
  sheetEndpointName,
} from './shapeshyft';
import { getCharacter } from './characters';
import { hairstyleGuide } from './hairstyle-guide';
import {
  PORTRAIT_WARDROBE,
  lookalikeStylingPrompt,
  requestedHairstylePrompt,
  resizeLookalikeReference,
  UPRIGHT_REFERENCE_PORTRAIT,
} from './lookalike';

function withoutHairstyle(spec: FaceSpec): FaceSpec {
  const {
    hairTexture, hairDensity, hairLength, hairStyle,
    hairStyleDetails, strandThickness, hairline, balding, ...face
  } = spec;
  return face;
}

/** Transient reference images, keyed by job id (never persisted — see header). */
const pendingReferenceImages = new Map<string, string>();
/** Transient EXTRA reference images (e.g. clothing), keyed by job id. */
const pendingExtraReferenceImages = new Map<string, string[]>();
/** Supplied catalog tiles are transient, separate from likeness images. */
const pendingHairstyleGuides = new Map<string, string>();

/** The transient inputs for a sheet job (the resolved reference + stage input). */
interface SheetJobData {
  characterKind?: string;
  kind: SheetKind;
  /** The resolved `data:` reference image (from the selected image or an upload). */
  referenceImage: string;
  traits?: HeadSheetTraits;
  body?: BodySpec;
  wardrobe?: WardrobeSpec;
}
/** Transient sheet-job inputs, keyed by job id (not persisted, like the above). */
const pendingSheetJobs = new Map<string, SheetJobData>();

/** The render step, injectable so tests can stub the provider. */
export type RenderFn = (
  prompt: string,
  referenceImage?: string,
  extraReferenceImages?: string[],
  endpoint?: string,
  hairstyleReference?: string
) => Promise<{ bytes: Uint8Array; mimeType: string }>;
let renderImage: RenderFn = generateImage;
export function setRenderImage(fn: RenderFn): void {
  renderImage = fn;
}
export function resetRenderImage(): void {
  renderImage = generateImage;
}

const imageKey = (userId: string, generationId: string, imageId: string) =>
  `images/${userId}/${generationId}/${imageId}.png`;

/**
 * Resolve the base (partial) spec and the owning character. An inline `spec`
 * (the editor's live draft) is rendered as-is, but the generation is still
 * associated with `characterId` when one is given — so the images land in that
 * character's gallery. Passing a `characterId` always validates ownership
 * (`getCharacter` throws for someone else's / a missing character).
 */
async function resolveBaseSpec(
  entityId: string,
  req: { characterId?: string; spec?: CharacterSpec; kind?: string }
): Promise<{ spec: CharacterSpec; characterId: string | null; kind: string; upright?: boolean; height?: CharacterHeight | null }> {
  // A saved character's own kind is authoritative; an inline request uses its kind.
  if (req.spec) {
    if (req.characterId) {
      const character = await getCharacter(entityId, req.characterId);
      return { spec: req.spec, height: character.height, upright: character.upright, characterId: character.id, kind: character.kind };
    }
    return { spec: req.spec, characterId: null, kind: req.kind ?? 'human' };
  }
  if (req.characterId) {
    const character = await getCharacter(entityId, req.characterId);
    return {
      spec: character.spec,
      height: character.height, upright: character.upright,
      characterId: character.id,
      kind: character.kind,
    };
  }
  return { spec: {}, characterId: null, kind: req.kind ?? 'human' };
}

/**
 * Create a job: reserve the full cost, persist a pending row, start the pump.
 * Throws INSUFFICIENT_CREDITS (402) when the balance can't cover the reserve.
 */
export async function enqueueGeneration(
  entityId: string,
  userId: string,
  req: PortraitRequest
): Promise<string> {
  const params = portraitParamsSchema.parse(req.params);
  const cost = params.count;

  const id = makeId('generation', crypto.randomUUID().replace(/-/g, ''));
  const { spec, characterId, kind, height, upright } = await resolveBaseSpec(entityId, req);
  const description = height && params.shot === 'full-length'
    ? [req.description, `${heightLabel(upright ? "human" : kind)}: ${formatHeight(height)}.`].filter(Boolean).join(' ')
    : req.description;
  if (params.headModel && kind !== 'human')
    throw new HttpError(400, 'A 3D head reference requires a human character');
  if (params.preservePhotoHairstyle && kind !== 'human')
    throw new HttpError(400, 'A reference hairstyle requires a human character');
  if (params.requestedHairstyle && kind !== 'human')
    throw new HttpError(400, 'A catalog hairstyle requires a human character');
  const resizeLevel = params.lookalikeLevel;
  const referenceImage = req.referenceImage && resizeLevel && !params.headModel
    ? await resizeLookalikeReference(req.referenceImage, resizeLevel)
    : req.referenceImage;
  const extraReferenceImages = req.referenceImages?.slice();
  if (params.headModel && resizeLevel && extraReferenceImages?.[0])
    extraReferenceImages[0] = await resizeLookalikeReference(extraReferenceImages[0], resizeLevel);

  // Reserve the full cost atomically against the entity (402 if short).
  const reserved = await reserveCredits(entityId, cost, `gen:${id}`);
  if (!reserved.success) {
    throw new HttpError(402, 'Not enough credits', {
      required: cost,
      balance: reserved.balance,
    });
  }

  // Persist the pending job. If the insert fails — most likely a duplicate
  // idempotency key racing another request — release the reserve so it can't
  // leak, and hand back the job that won the race.
  try {
    await getDb()
      .insert(generations)
      .values({
        id,
        userId,
        entityId,
        characterId,
        characterKind: kind as CharacterKind,
        spec,
        demographics: req.demographics ?? null,
        prompt: null,
        description: description ?? null,
        imageNote: characterId ? req.imageNote ?? null : null,
        params,
        status: 'pending',
        creditsSpent: 0,
        reservedCredits: cost,
        error: null,
        idempotencyKey: req.idempotencyKey ?? null,
      });
  } catch (err) {
    await releaseCredits(entityId, cost, `gen:${id}`);
    if (req.idempotencyKey) {
      const [existing] = await getDb()
        .select({ id: generations.id })
        .from(generations)
        .where(
          and(
            eq(generations.userId, userId),
            eq(generations.idempotencyKey, req.idempotencyKey)
          )
        );
      if (existing) return existing.id;
    }
    throw err;
  }

  if (referenceImage) pendingReferenceImages.set(id, referenceImage);
  if (extraReferenceImages?.length)
    pendingExtraReferenceImages.set(id, extraReferenceImages);
  if (req.hairstyleReference) pendingHairstyleGuides.set(id, req.hairstyleReference);
  startNext(userId);
  return id;
}

/**
 * Create a sheet job (head/body/clothed). Reserves the stage's expected image
 * count up front (settled to what the provider actually returns), persists a
 * pending row tagged with `kind` + `sourceImageId`, and stashes the resolved
 * reference + stage input transiently (like `referenceImage`, not persisted).
 */
export async function enqueueSheet(
  entityId: string,
  userId: string,
  req: SheetRequest,
  data: SheetJobData
): Promise<string> {
  const cost = SHEET_EXPECTED_COUNT[req.kind];
  const id = makeId('generation', crypto.randomUUID().replace(/-/g, ''));

  const reserved = await reserveCredits(entityId, cost, `gen:${id}`);
  if (!reserved.success) {
    throw new HttpError(402, 'Not enough credits', {
      required: cost,
      balance: reserved.balance,
    });
  }

  try {
    await getDb()
      .insert(generations)
      .values({
        id,
        userId,
        entityId,
        characterId: req.characterId ?? null,
        spec: null,
        demographics: null,
        prompt: null,
        params: generationParamsSchema.parse({ count: cost }),
        kind: req.kind,
        sourceImageId: req.sourceImageId ?? null,
        status: 'pending',
        creditsSpent: 0,
        reservedCredits: cost,
        error: null,
        idempotencyKey: req.idempotencyKey ?? null,
      });
  } catch (err) {
    await releaseCredits(entityId, cost, `gen:${id}`);
    if (req.idempotencyKey) {
      const [existing] = await getDb()
        .select({ id: generations.id })
        .from(generations)
        .where(
          and(
            eq(generations.userId, userId),
            eq(generations.idempotencyKey, req.idempotencyKey)
          )
        );
      if (existing) return existing.id;
    }
    throw err;
  }

  pendingSheetJobs.set(id, data);
  startNext(userId);
  return id;
}

/** Flip the user's oldest pending job to running; null if none / lost the slot. */
async function promoteNext(userId: string): Promise<string | null> {
  const [next] = await getDb()
    .select({ id: generations.id })
    .from(generations)
    .where(and(eq(generations.userId, userId), eq(generations.status, 'pending')))
    .orderBy(asc(generations.createdAt), asc(generations.id))
    .limit(1);
  if (!next) return null;
  try {
    const updated = await getDb()
      .update(generations)
      .set({ status: 'running' })
      .where(and(eq(generations.id, next.id), eq(generations.status, 'pending')))
      .returning({ id: generations.id });
    return updated.length ? next.id : null;
  } catch {
    // The partial unique index rejected it — another job is already running.
    return null;
  }
}

/** Promote and launch the user's next job, detached. Safe to call spuriously. */
export function startNext(userId: string): void {
  void (async () => {
    const id = await promoteNext(userId);
    if (id) void runJob(id).catch((err) => log('error', 'runJob crashed', { id, error: String(err) }));
  })();
}

async function finish(
  id: string,
  fields: {
    status: 'succeeded' | 'failed';
    creditsSpent?: number;
    prompt?: string | null;
    error?: string | null;
  }
): Promise<void> {
  await getDb()
    .update(generations)
    .set({ ...fields, finishedAt: new Date() })
    .where(eq(generations.id, id));
}

/** Render a promoted job to completion, then pump the user's next one. */
export async function runJob(id: string): Promise<void> {
  const [job] = await getDb()
    .select()
    .from(generations)
    .where(eq(generations.id, id));
  if (!job || job.status !== 'running') return;

  // Sheet jobs take a different path: one provider call returns the whole sheet.
  if (job.kind && job.kind !== 'face') {
    await runSheetJob(job);
    return;
  }

  const userId = job.userId;
  // Entity that owns the images (set at enqueue; fall back for pre-migration rows).
  const entityId = job.entityId ?? (await personalEntityId(userId));
  const params = portraitParamsSchema.parse(job.params);
  const cost = params.count;
  // What kind of character this job generates: human (FaceSpec) or an animal
  // species. Drives which caster / compose / image endpoint the loop below uses.
  const characterKind = (job.characterKind ?? 'human') as CharacterKind;
  const animal = isAnimalKind(characterKind);
  const baseSpec = { ...((job.spec ?? {}) as CharacterSpec) };
  if (!animal) delete (baseSpec as FaceSpec).facialAccessories;
  // Human: demographic fields (sex, ancestry, age, build) are often set in the
  // SPEC, not the demographics object; resolve the effective demographics the same
  // way the caster does so the sex/ancestry skew is applied. Animal casting steers
  // off its own breed demographics instead.
  const demographics = animal
    ? ({} as Demographics)
    : resolveDemographics(
        baseSpec as FaceSpec,
        (job.demographics ?? {}) as Demographics
      );
  const animalDemo = (job.demographics ?? {}) as AnimalDemographics;
  const referenceImage = pendingReferenceImages.get(id);
  pendingReferenceImages.delete(id);
  const extraReferenceImages = pendingExtraReferenceImages.get(id);
  pendingExtraReferenceImages.delete(id);
  const suppliedHairstyleGuide = pendingHairstyleGuides.get(id);
  pendingHairstyleGuides.delete(id);
  const photoHair = params.preservePhotoHairstyle;
  // Older clients sent a chosen hairstyle only in FaceSpec. When a reference
  // competes with that value, honor it unless the caller asked to keep photo hair.
  const catalogHair = !animal && !photoHair
    ? params.requestedHairstyle ?? (referenceImage ? (baseSpec as FaceSpec).hairStyle : undefined)
    : undefined;
  const catalogDetails = (baseSpec as FaceSpec).hairStyle === catalogHair
    ? (baseSpec as FaceSpec).hairStyleDetails
    : undefined;
  const catalogGuide = catalogHair
    ? await hairstyleGuide(catalogHair, (baseSpec as FaceSpec).sex, suppliedHairstyleGuide)
    : undefined;
  const photoHairReference = params.headModel ? extraReferenceImages?.[0] : referenceImage;
  const referenceTraits = photoHair || catalogHair
    ? withoutHairstyle(baseSpec as FaceSpec)
    : baseSpec;
  const userPrompt = (job.description ?? '').trim().replace(
    'Keep the reference hairstyle and visible personal accessories, including earrings, glasses, piercings, and necklaces, unless my description or explicit edits request a change.',
    'Keep the reference hairstyle unless my description or explicit edits request a change.'
  );
  // A look-alike uses the uploaded photo and the uncast attribute draft.
  // Recognize older prompt wording so existing clients retain the same flow.
  const legacyLookalike = !!referenceImage &&
    userPrompt.startsWith('Render the SAME person shown in the reference photo');
  const isLookalike = !params.headModel && (!!params.lookalikeLevel || legacyLookalike ||
    userPrompt.startsWith(LOOKALIKE_PROMPT_START) ||
    userPrompt.startsWith('Create a new character with a subtle resemblance to the reference photo.'));
  const style = isLookalike ? visualStyleById(params.artStyle) : undefined;
  const referenceSex = (baseSpec as FaceSpec).sex;
  const lookalikePrompt = isLookalike
    ? [
        'Framing: ' + params.shot + '.',
        style && ('Art style: ' + style.name + '. ' + style.description),
        animal && characterKind !== 'other' && ('Requested animal species: ' + characterKind + '.'),
        params.styleNote,
        params.lookalikeLevel && (
          'Selected look-alike level: ' + params.lookalikeLevel + '. ' +
          LOOKALIKE_PROFILES[params.lookalikeLevel].direction
        ),
        userPrompt,
        !animal && referenceSex && !userPrompt.includes('\n\nReference presentation: ') &&
          ('Reference presentation: ' + referenceSex + '. Apply it unless the description or explicit edits request a different one.'),
        !animal && lookalikeStylingPrompt(referenceTraits as FaceSpec, !!catalogHair),
        Object.keys(referenceTraits).length > 0 && ('Reference attributes\n' + JSON.stringify(referenceTraits)),
      ].filter(Boolean).join('\n\n')
    : undefined;

  const started = Date.now();
  const storage = getStorage();
  const imageRows: (typeof generationImages.$inferInsert)[] = [];
  let firstPrompt: string | null = null;
  let lastError: string | null = null;

  for (let i = 0; i < cost; i++) {
    try {
      if (params.lookalikeLevel && !referenceImage)
        throw new HttpError(422, 'The look-alike reference is no longer available. Upload it again and retry.');
      if (params.headModel && !referenceImage)
        throw new HttpError(422, 'The 3D head reference is no longer available. Rebuild the head and retry.');
      if (photoHair && !photoHairReference)
        throw new HttpError(422, 'The hairstyle reference is no longer available. Upload it again and retry.');
      // Ephemeral: re-cast the unset traits for every image → a new coherent
      // individual each time (fresh seed per image). Human casting descends the
      // ancestry taxonomy; animal casting draws from breed-weighted odds. Both are
      // first-party data, deterministic, no network call.
      let spec: CharacterSpec;
      let prompt = lookalikePrompt ?? '';
      if (animal) {
        const species = characterKind as AnimalSpecies;
        const cast = castAnimalSpec(
          species,
          baseSpec as Record<string, unknown>,
          animalDemo,
          params.seed === undefined
            ? {}
            : { seed: hashSeed(`${params.seed}:${i}`) }
        );
        spec = cast.spec as CharacterSpec;
        // Non-bypassable completeness gate before either compose path.
        assertCompleteAnimalSpec(species, cast.spec);
        if (!isLookalike) {
          try {
            prompt = await composeAnimalRemote(species, cast.spec, {
              shot: params.shot,
              expression: params.expression,
              artStyle: params.artStyle,
            });
          } catch (err) {
            log('warn', '[job] remote animal compose failed; using local composeAnimalPrompt', {
              id,
              error: err instanceof Error ? err.message : String(err),
            });
            prompt = composeAnimalPrompt(species, cast.spec, {
              pose: params.shot,
              expression: params.expression,
            });
          }
        }
      } else {
        const cast = castFaceSpec(catalogHair
          ? { ...baseSpec as FaceSpec, hairStyle: catalogHair, hairStyleDetails: catalogDetails }
          : baseSpec as FaceSpec, demographics, {
          conformity: params.conformity,
          lookBatch: { index: i, seed: hashSeed(id) },
          ...(params.seed === undefined
            ? {}
            : { seed: hashSeed(`${params.seed}:${i}`) }),
        });
        spec = cast.spec;
        // Enforce completeness BEFORE either compose path, so an incomplete spec
        // fails the image loudly rather than being quietly free-chosen.
        assertCompleteSpec(cast.spec);
        // Two-stage: an LLM writes the prose prompt from the complete spec; fall
        // back to the local deterministic composer if that endpoint is down.
        if ((photoHair || catalogHair) && !isLookalike) {
          // The selected hairstyle or reference image supplies the hair cues.
          prompt = composePrompt(withoutHairstyle(cast.spec), params);
        } else if (!isLookalike) {
          const { head3d: _head3d, ...portraitTraits } = cast.spec;
          try {
            prompt = `${await composeRemote(portraitTraits, params.shot, params.expression, params.artStyle)} ${composeEyeOpeningClause(portraitTraits)} ${composeLipClause(portraitTraits)}`.trim();
          } catch (err) {
            log('warn', '[job] remote compose failed; using local composePrompt', {
              id,
              error: err instanceof Error ? err.message : String(err),
            });
            prompt = composePrompt(cast.spec, params);
          }
        }
      }
      if (!isLookalike && userPrompt)
        prompt = `${prompt} ${userPrompt}`.trim();
      if (params.headModel) {
        const geometry = 'Use the first reference image as the approved 3D head. Preserve its facial proportions, contours and feature placement. Render the requested portrait style, expression, hairstyle, skin and appearance attributes. Treat the reference lighting, materials and background as preview settings.';
        const likeness = params.lookalikeLevel
          ? ` Use the second reference for compatible likeness cues. ${LOOKALIKE_PROFILES[params.lookalikeLevel].direction}`
          : '';
        const face = spec as FaceSpec;
        const hairstyle = !photoHair && !catalogHair && HAIRSTYLE_CATALOG.find((style) => style.id === face.hairStyle);
        const hair = hairstyle && ('description' in hairstyle
          ? `Requested hairstyle: ${hairstyle.label}. ${hairstyle.description}.`
          : `Requested hairstyle: ${hairstyle.label}.`);
        const details = !photoHair && !catalogHair && face.hairStyleDetails && `Hairstyle details: ${face.hairStyleDetails}.`;
        prompt = [geometry + likeness, hair, details, prompt].filter(Boolean).join('\n\n');
      }
      if (photoHair) {
        const reference = params.headModel ? 'second reference image' : 'reference image';
        const scope = params.lookalikeLevel ? '' : ' Use the photo only for the hairstyle.';
        prompt = `Keep the exact hairstyle from the ${reference}, including its cut, length, part, texture, and arrangement. This choice takes precedence over hairstyle cues in the description or 3D preview.${scope}\n\n${prompt}`;
      }
      if (catalogHair) {
        prompt = [
          'Explicit attribute overrides\n' +
            requestedHairstylePrompt(catalogHair, catalogDetails, !!catalogGuide),
          prompt,
        ].join('\n\n');
      }
      if (!animal) {
        prompt = [
          (referenceImage || extraReferenceImages?.length || catalogGuide) && UPRIGHT_REFERENCE_PORTRAIT,
          PORTRAIT_WARDROBE,
          prompt,
        ].filter(Boolean).join('\n\n');
      }
      if (!firstPrompt) firstPrompt = prompt;
      const r = await renderImage(
        prompt,
        referenceImage,
        extraReferenceImages,
        animal ? animalImageEndpointName() : undefined,
        catalogGuide
      );
      const imageId = makeId('image', crypto.randomUUID().replace(/-/g, ''));
      const key = imageKey(userId, id, imageId);
      await storage.put(key, r.bytes, r.mimeType);
      imageRows.push({
        id: imageId,
        generationId: id,
        userId,
        entityId,
        storageKey: key,
        mimeType: r.mimeType,
        characterKind,
        spec,
        prompt,
        // A variation run carries the owning character, so its images are that
        // character's headshots (1:M). A loose run has null here.
        characterId: job.characterId ?? null,
        note: job.characterId ? job.imageNote ?? null : null,
        shot: params.shot ?? null,
        width: null,
        height: null,
      });
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      log('warn', '[job] image failed', { id, index: i, error: lastError });
    }
  }

  const delivered = imageRows.length;
  if (delivered > 0) await getDb().insert(generationImages).values(imageRows);

  // Settle: release whatever we reserved but didn't deliver, to the owning
  // entity (the one that reserved at enqueue).
  if (delivered < cost) {
    await releaseCredits(entityId, cost - delivered, `gen:${id}`);
  }

  await finish(id, {
    status: delivered > 0 ? 'succeeded' : 'failed',
    creditsSpent: delivered,
    prompt: firstPrompt,
    error: delivered > 0 ? null : (lastError ?? 'Image generation failed'),
  });
  log('info', '[job] finished', {
    id,
    delivered,
    cost,
    ms: Date.now() - started,
  });

  startNext(userId);
}

/**
 * Render a sheet job: compose the stage prompt, make ONE provider call that
 * returns the whole sheet, store each image tagged with its view/direction
 * role, then settle credits (release any the provider didn't deliver).
 */
async function runSheetJob(job: typeof generations.$inferSelect): Promise<void> {
  const { id, userId } = job;
  const entityId = job.entityId ?? (await personalEntityId(userId));
  const kind = job.kind as SheetKind;
  const reserved = job.reservedCredits;
  const data = pendingSheetJobs.get(id);
  pendingSheetJobs.delete(id);

  const started = Date.now();
  const storage = getStorage();
  const imageRows: (typeof generationImages.$inferInsert)[] = [];
  let prompt: string | null = null;
  let error: string | null = null;

  try {
    if (!data) {
      // Inputs are transient; a job that outlived a restart has lost them.
      throw new Error('Sheet inputs were lost (likely a server restart)');
    }
    prompt = composeSheetPrompt(kind, {
      traits: data.traits,
      body: data.body,
      characterKind: data.characterKind,
      wardrobe: data.wardrobe,
    });
    const images = await generateSheet(prompt, data.referenceImage, sheetEndpointName(kind));
    const roles = SHEET_ROLES[kind];
    for (let i = 0; i < images.length; i++) {
      const img = images[i]!;
      const imageId = makeId('image', crypto.randomUUID().replace(/-/g, ''));
      const key = imageKey(userId, id, imageId);
      await storage.put(key, img.bytes, img.mimeType);
      imageRows.push({
        id: imageId,
        generationId: id,
        userId,
        entityId,
        storageKey: key,
        mimeType: img.mimeType,
        prompt,
        role: roles[i] ?? `view-${i + 1}`,
        width: null,
        height: null,
      });
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    log('warn', '[sheet] failed', { id, kind, error });
  }

  const delivered = imageRows.length;
  if (delivered > 0) await getDb().insert(generationImages).values(imageRows);
  if (delivered < reserved) {
    await releaseCredits(entityId, reserved - delivered, `gen:${id}`);
  }

  await finish(id, {
    status: delivered > 0 ? 'succeeded' : 'failed',
    creditsSpent: delivered,
    prompt,
    error: delivered > 0 ? null : (error ?? 'Sheet generation failed'),
  });
  log('info', '[sheet] finished', { id, kind, delivered, ms: Date.now() - started });

  startNext(userId);
}

/**
 * Boot sweep: any job still `running` at startup died with the previous process,
 * so fail it and release its reserve; then re-pump every user with pending work.
 */
export async function recoverOrphanedJobs(): Promise<void> {
  const stuck = await getDb()
    .select()
    .from(generations)
    .where(eq(generations.status, 'running'));
  for (const job of stuck) {
    if (job.reservedCredits > 0) {
      const entityId = job.entityId ?? (await personalEntityId(job.userId));
      await releaseCredits(entityId, job.reservedCredits, `gen:${job.id}`);
    }
    await finish(job.id, {
      status: 'failed',
      creditsSpent: 0,
      error: 'Interrupted by a server restart',
    });
  }
  const users = await getDb()
    .selectDistinct({ userId: generations.userId })
    .from(generations)
    .where(eq(generations.status, 'pending'));
  for (const u of users) startNext(u.userId);
  if (stuck.length > 0 || users.length > 0) {
    log('info', '[jobs] recovery swept', {
      failed: stuck.length,
      pumpedUsers: users.length,
    });
  }
}
