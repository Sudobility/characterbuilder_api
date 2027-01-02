import sharp from 'sharp';
import { z } from 'zod';
import {
  directions,
  slotNames,
  pieceSchema,
  outfitPieces,
  outfitProblem,
  studioCost,
  effectiveHeight,
  cm,
  type Character,
  type Piece,
  type StudioAction,
  type StudioEntry as Entry,
  type StudioJob,
  type StudioData,
} from '@sudobility/characterbuilder_types';
import { getClient } from '../db';
import { HttpError } from '../lib/errors';
import { getEnv } from '../lib/env-helper';
import { getCharacter } from './characters';
import { getImageBytes } from './generation';
import { generateImage, postStructured } from './shapeshyft';
import { reserveCredits, releaseCredits } from './credits';
import {
  normalizeImage,
  contactSheet,
  estimateAnchors,
  lineup,
  imageUri,
} from './composition';

const uid = () => crypto.randomUUID();
const invalid = (message: string): never => {
  throw new HttpError(400, message);
};
const pose = (c: Character) =>
  c.kind === 'human'
    ? 'human'
    : c.upright
      ? 'upright ' + c.kind
      : 'sitting ' + c.kind;
const metadata = (pieces: Piece[]) =>
  pieces
    .map((p) => p.slot + ' — ' + p.name + '; ' + p.description + '; ' + p.tags)
    .join('\n');
type Task = StudioJob & {
  request: StudioAction;
  cache: Record<string, string>;
  target: string;
};
function publicJob({ request, cache, target, ...job }: Task): StudioJob {
  return job;
}
async function put(
  entity: string,
  type: string,
  id: string,
  data: object,
  bytes?: Buffer
) {
  const sql = getClient();
  await sql`insert into studio_records(entity_id,type,id,data,bytes) values(${entity},${type},${id},${JSON.stringify(data)}::jsonb,${bytes ?? null})
 on conflict(entity_id,id) do update set data=excluded.data where studio_records.type=excluded.type`;
}
async function lookup<T>(entity: string, type: string, id: string): Promise<T> {
  const sql = getClient();
  const [r] =
    await sql`select data from studio_records where entity_id=${entity} and type=${type} and id=${id}`;
  if (!r) throw new HttpError(404, 'Studio record not found');
  return r.data;
}
export const task = (entity: string, id: string) =>
  lookup<Task>(entity, 'job', id);
export async function status(entity: string, id: string) {
  return publicJob(await task(entity, id));
}
export async function studioImage(
  entity: string,
  id: string,
  internal = false
) {
  const sql = getClient();
  const [row] =
    await sql`select bytes from studio_records where entity_id=${entity} and id=${id} and type='asset' and (${internal} or data->>'access'='public')`;
  if (!row?.bytes) throw new HttpError(404, 'Image unavailable');
  return Buffer.from(row.bytes);
}
export async function studioList(entity: string): Promise<StudioData> {
  const sql = getClient();
  const rows =
    await sql`select data from studio_records where entity_id=${entity} and type='entry' order by created_at desc`;
  const jobs =
    await sql`select data-'request'-'cache'-'target' as data from studio_records where entity_id=${entity} and type='job' order by created_at desc limit 100`;
  return { entries: rows.map((r) => r.data), jobs: jobs.map((r) => r.data) };
}
export function matchingSheet(entries: Entry[], c: Character, outfit: string) {
  const s = entries.find(
    (e) =>
      e.kind === 'body' &&
      !e.archived &&
      e.character === c.id &&
      e.pose === pose(c) &&
      e.outfit === outfit &&
      directions.every((d) => e.views?.[d]) &&
      new Set(directions.map((d) => e.views?.[d])).size === 8
  );
  if (!s)
    throw Error(
      'Generate the complete eight-view sheet for ' +
        c.name +
        ' in this outfit first.'
    );
  return s;
}
const provider = {
  async analyze(image?: string, theme?: string, variation?: string) {
    const raw = await postStructured(
      getEnv('SHAPESHYFT_WARDROBE_ENDPOINT', 'character-wardrobe')!,
      { image, theme, variation, slots: slotNames }
    );
    return z.object({ pieces: z.array(pieceSchema).min(1).max(32) }).parse(raw)
      .pieces;
  },
  async render(prompt: string, ref?: string, upscale = false) {
    const endpoint = upscale
      ? getEnv('SHAPESHYFT_UPSCALE_ENDPOINT', 'character-upscale')
      : getEnv('SHAPESHYFT_STUDIO_ENDPOINT', 'character-studio');
    return normalizeImage(
      Buffer.from(
        (await generateImage(prompt, ref, undefined, endpoint)).bytes
      ),
      16384
    );
  },
};
export const studioProvider = provider;
export async function runStudio(entity: string, t: Task): Promise<string> {
  const a = t.request;
  const entry = async (id: string, k?: Entry['kind']) => {
    const e = await lookup<Entry>(entity, 'entry', id);
    if (k && e.kind !== k) invalid('Incorrect studio item type');
    return e;
  };
  const checkpoint = () => put(entity, 'job', t.id, t);
  const asset = async (buf: Buffer, access = 'private') => {
    const id = uid();
    await put(entity, 'asset', id, { access }, buf);
    return id;
  };
  const load = (id: string) => studioImage(entity, id, true);
  const save = async (e: Entry, buf?: Buffer, exportable = false) => {
    if (buf) {
      e.image = await asset(buf, exportable ? 'public' : 'private');
      e.thumb = await asset(
        await sharp(buf)
          .resize(640, 640, { fit: 'inside', withoutEnlargement: true })
          .png()
          .toBuffer(),
        'public'
      );
    }
    await put(entity, 'entry', e.id, e);
    return e.id;
  };
  const cached = async (
    key: string,
    fn: () => Promise<Buffer>,
    paid = true
  ) => {
    if (t.cache[key]) return load(t.cache[key]!);
    const buf = await fn();
    t.cache[key] = await asset(buf);
    if (paid) {
      t.completed++;
      t.spent++;
    }
    await checkpoint();
    return buf;
  };
  const outfit = async (id: string, c?: Character) => {
    const o = await entry(id, 'outfit');
    const selected = await Promise.all(o.items!.map((i) => entry(i)));
    const expanded: Entry[] = [];
    for (const item of selected) {
      if (item.kind === 'set')
        expanded.push(
          ...(await Promise.all(item.items!.map((i) => entry(i, 'piece'))))
        );
      else expanded.push(item);
    }
    const pieces = outfitPieces(selected, expanded);
    const problem = outfitProblem(pieces, c);
    if (problem) invalid(problem);
    return { o, pieces, expanded };
  };
  const makePiece = async (
    p: Piece,
    reference: string | undefined,
    index: number,
    draft = false,
    variation = '',
    generate = true
  ) => {
    const buf = await cached(
      'piece' + index,
      async () =>
        generate
          ? provider.render(
              'One isolated catalog product on pure white. No model, body, hanger, text, logos or other items. ' +
                (reference
                  ? 'Extract only the specified item from the reference and preserve its details. '
                  : '') +
                metadata([p]) +
                ' ' +
                variation,
              reference
            )
          : normalizeImage(Buffer.from(reference!.split(',')[1]!, 'base64')),
      generate
    );
    const piece = { ...p };
    if (generate && a.op === 'piece' && piece.slot === 'Shoes')
      delete piece.estimateCm;
    if (p.slot === 'Shoes' && piece.estimateCm == null) {
      try {
        const result = await provider.analyze(
          imageUri(await normalizeImage(buf, 768))
        );
        piece.estimateCm = result.find((x) => x.slot === 'Shoes')?.estimateCm;
      } catch {
        /* Manual lift is required when analysis is unavailable. */
      }
    }
    const id = t.target + '-piece-' + index;
    const designSource =
      a.op === 'piece' && a.image
        ? await asset(
            await normalizeImage(
              Buffer.from(a.image.split(',')[1]!, 'base64'),
              2048
            )
          )
        : undefined;
    await save(
      {
        id,
        kind: 'piece',
        name: p.name,
        piece,
        draft,
        reference: designSource,
        settings: variation,
        source:
          a.op === 'piece'
            ? a.source
            : a.op === 'import'
              ? a.analysis
              : undefined,
      },
      buf,
      true
    );
    return id;
  };
  switch (a.op) {
    case 'archive':
    case 'keep': {
      const e = await entry(a.id);
      if (a.op === 'archive') e.archived = a.archived;
      else {
        e.draft = false;
        for (const child of e.items ?? []) {
          const member = await entry(child);
          if (member.draft) await save({ ...member, draft: false });
          for (const i of member.items ?? []) {
            const p = await entry(i);
            if (p.draft) await save({ ...p, draft: false });
          }
        }
      }
      return save(e);
    }
    case 'anchors': {
      const e = await entry(a.sheet, 'body');
      return save({ ...e, anchors: a.anchors });
    }
    case 'piece': {
      const source = a.source ? await entry(a.source, 'piece') : undefined;
      const image =
        a.image ?? (source ? imageUri(await load(source.image!)) : undefined);
      if (!a.generate && !image)
        invalid('Choose an image or generate a piece.');
      return makePiece(a.piece, image, 0, a.draft, a.variation, a.generate);
    }
    case 'analyze': {
      const image = a.image
        ? await normalizeImage(
            Buffer.from(a.image.split(',')[1]!, 'base64'),
            2048
          )
        : undefined;
      const pieces = await provider.analyze(
        image ? imageUri(image) : undefined,
        a.theme,
        a.variation
      );
      const id = await save(
        {
          kind: 'analysis',
          name: a.theme ?? 'Imported outfit',
          id: t.target,
          pieces,
          settings: a.variation,
        },
        image
      );
      t.spent = t.completed = 1;
      return id;
    }
    case 'import': {
      const analysis = await entry(a.analysis, 'analysis');
      const ref = analysis.image
        ? imageUri(await load(analysis.image))
        : undefined;
      const slots = new Map<string, string[]>();
      for (const [i, p] of analysis.pieces!.entries()) {
        const id = await makePiece(p, ref, i, !!a.draft);
        slots.set(p.slot, [...(slots.get(p.slot) ?? []), id]);
      }
      const items: string[] = [];
      for (const [slot, ids] of slots) {
        if (ids.length === 1) items.push(ids[0]!);
        else
          items.push(
            await save({
              id: uid(),
              name: slot + ' set · ' + analysis.name,
              items: ids,
              kind: 'set',
              draft: a.draft,
            })
          );
      }
      return save({
        name: analysis.name,
        items,
        kind: 'outfit',
        id: t.target,
        source: a.analysis,
        draft: a.draft,
      });
    }
    case 'outfit': {
      const selected = await Promise.all(a.items.map((i) => entry(i)));
      const slots = new Set<string>();
      for (const s of selected) {
        if (s.kind !== 'piece' && s.kind !== 'set')
          invalid('Select pieces or sets.');
        const p = s.piece ?? (await entry(s.items![0]!, 'piece')).piece!;
        if (slots.has(p.slot)) invalid('Choose one item or set per category.');
        slots.add(p.slot);
      }
      const problem = outfitProblem(
        [...slots].map((slot) => ({
          slot,
          name: slot,
          description: '',
          tags: '',
        }))
      );
      if (problem) invalid(problem);
      return save({
        id: t.target,
        kind: 'outfit',
        name: a.name,
        items: a.items,
      });
    }
    case 'group': {
      if (
        new Set(a.configurations.map((x) => x.name)).size !==
        a.configurations.length
      )
        invalid('Use distinct configuration names.');
      if (a.members.length < 2) invalid('Choose at least two characters.');
      if (a.source) await entry(a.source, 'group');
      for (const member of a.members) {
        const c = await getCharacter(entity, member);
        for (const cfg of a.configurations) {
          const id = cfg.outfits[member];
          if (!id) invalid('Assign each character an outfit.');
          await outfit(id!, c);
          const pinned = cfg.sheets?.[member];
          if (pinned) matchingSheet([await entry(pinned, 'body')], c, id!);
        }
      }
      return save({
        id: a.source ?? t.target,
        name: a.name,
        kind: 'group',
        members: a.members,
        configurations: a.configurations,
      });
    }
    case 'lineup': {
      const g = await entry(a.group, 'group');
      const cfg =
        g.configurations!.find((x) => x.name === a.configuration) ??
        invalid('Select a configuration.');
      const order = a.order ?? g.members!;
      if (
        order.length < 2 ||
        order.length !== g.members!.length ||
        order.some((id) => !g.members!.includes(id))
      )
        invalid('Select at least two group members and include each once.');
      const { entries } = await studioList(entity);
      const subjects = [];
      const missing: string[] = [];
      for (const id of order) {
        const c = await getCharacter(entity, id),
          oid = cfg.outfits[id]!;
        try {
          const { pieces } = await outfit(oid, c);
          const selected = cfg.sheets?.[id];
          const s = matchingSheet(
            selected ? entries.filter((e) => e.id === selected) : entries,
            c,
            oid
          );
          subjects.push({
            image: await load(s.views!.front!),
            height: effectiveHeight(c, pieces),
            anchors: s.anchors!,
            id,
            sheet: s.id,
          });
        } catch (err) {
          missing.push((c.name ?? id) + ' — ' + (err as Error).message);
        }
      }
      if (missing.length) invalid(missing.join('\n'));
      if (a.sort) subjects.sort((x, y) => x.height - y.height);
      const buf = await lineup(subjects, a.preview ? 1600 : a.width);
      return save(
        {
          id: t.target,
          kind: 'lineup',
          source: g.id,
          name:
            g.name + ' · ' + a.configuration + (a.preview ? ' · preview' : ''),
          members: subjects.map((x) => x.id),
          items: subjects.map((x) => x.sheet),
        },
        buf,
        true
      );
    }
    case 'mannequin':
    case 'sheet': {
      const c =
        a.op === 'sheet' ? await getCharacter(entity, a.character) : undefined;
      const wardrobe = a.outfit ? await outfit(a.outfit, c) : undefined;
      const clothes = wardrobe
        ? 'Apply listed layers in order from innermost to outermost. Wear ONLY these pieces, matching the product images. Never add other clothing, accessories, props or layers. Ignore clothing from face references. Swimwear alone means only swimwear.\n' +
          metadata(wardrobe.pieces)
        : '';
      const refs: Buffer[] = [];
      if (wardrobe)
        for (const piece of wardrobe.expanded)
          refs.push(await normalizeImage(await load(piece.image!), 512));
      if (a.op === 'mannequin') {
        const imageUriFromRefs = await referenceBoard(refs);
        const buf = await cached('preview', () =>
          provider.render(
            'Full-length product preview on a featureless solid opaque neutral gray store mannequin on white. ' +
              clothes,
            imageUriFromRefs!
          )
        );
        return save(
          {
            id: t.target,
            kind: 'mannequin',
            name: wardrobe!.o.name + ' · preview',
            outfit: a.outfit,
          },
          buf,
          true
        );
      }
      const prior = a.replace ? await entry(a.replace) : undefined;
      if (
        !!a.direction !== !!prior ||
        (prior &&
          (prior.character !== a.character ||
            prior.outfit !== a.outfit ||
            prior.pose !== pose(c!) ||
            prior.kind !== (a.outfit ? 'body' : 'head')))
      )
        invalid('Choose a matching sheet and one direction to replace.');
      const portrait = a.portrait ?? c!.previewImageId;
      const head = a.head ? await entry(a.head, 'head') : undefined;
      if (head && (head.character !== c!.id || head.pose !== pose(c!)))
        invalid('Use the same character for the close-up.');
      if (!head && !portrait && !prior) invalid('Select a front portrait.');
      const face = prior?.reference
        ? await load(prior.reference)
        : head
          ? await load(head.views![a.view ?? 'front']!)
          : await normalizeImage(
              Buffer.from((await getImageBytes(entity, portrait!)).bytes),
              1536
            );
      const reference = prior?.reference ?? (await asset(face));
      const views: Record<string, string> = { ...prior?.views };
      const style = wardrobe
        ? 'Exactly one full-length figure, orthographic, in neutral pose, top of head and soles visible. Pure white seamless background, no shadows, labels or floor. ' +
          (c!.kind !== 'human' && !c!.upright
            ? 'Sitting naturally. '
            : 'Standing upright, feet on one plane. ') +
          (c!.height ? 'Base height in cm ' + cm(c!.height) + '. ' : '') +
          clothes
        : 'One close-up, head only through base of neck. Keep face shape, hair, features, proportions and style identical. Neutral expression, white background.';
      for (const [i, d] of directions.entries()) {
        if (a.direction && d !== a.direction) continue;
        const references = [
          face,
          ...(d !== 'front' && views.front ? [await load(views.front)] : []),
          ...refs,
        ];
        const ref = await referenceBoard(references);
        await cached(d, () =>
          provider.render(
            'Produce one image, no grid. Use the first reference for identity and the other references for consistency. Same ' +
              pose(c!) +
              ' character. ' +
              style +
              '\nRequired camera: eye level ' +
              d +
              ' (' +
              i * 45 +
              ' degrees from front toward character left). Highest native resolution.',
            ref
          )
        );
        views[d] = t.cache[d]!;
      }
      const front = await load(views.front!);
      const previews: Record<string, string> = { ...prior?.previews };
      for (const d of directions)
        if (!previews[d] || d === a.direction)
          previews[d] = await asset(
            await normalizeImage(await load(views[d]!), 480),
            'public'
          );
      const anchors = wardrobe
        ? prior?.anchors && a.direction !== 'front'
          ? prior.anchors
          : await estimateAnchors(front)
        : undefined;
      const calibration = wardrobe
        ? await asset(await normalizeImage(front, 720), 'public')
        : undefined;
      const preview = await contactSheet(
        await Promise.all(directions.map((d) => load(views[d]!))),
        4,
        240,
        wardrobe ? 408 : 240
      );
      return save(
        {
          kind: wardrobe ? 'body' : 'head',
          id: t.target,
          character: c!.id,
          name:
            (c!.name ?? 'Character') + ' · ' + (wardrobe?.o.name ?? 'Close-up'),
          outfit: a.outfit,
          pose: pose(c!),
          reference,
          anchors,
          views,
          calibration,
          previews,
        },
        preview
      );
    }
    case 'export': {
      const sheet = await entry(a.sheet);
      if (!sheet.views || !directions.every((d) => sheet.views?.[d]))
        invalid('Complete all views first.');
      const w = a.width / 4,
        h = sheet.kind === 'body' ? Math.round(w * 1.7) : w;
      const images = [];
      for (const d of directions) {
        const original = await load(sheet.views![d]!);
        const m = await sharp(original).metadata();
        if (a.method === 'ai' && Math.min(w / m.width!, h / m.height!) > 1) {
          const up = await cached(d, () =>
            provider.render(
              'Upscale this exact image to maximum native detail. Preserve pose, framing, identity, colors and costume without changes.',
              imageUri(original),
              true
            )
          );
          images.push(up);
        } else images.push(original);
      }
      return save(
        {
          id: t.target,
          kind: 'export',
          name: sheet.name + ' · ' + a.width + ' px',
          source: sheet.id,
          settings: a.method,
        },
        await contactSheet(images, 4, w, h),
        true
      );
    }
    default:
      return invalid('Invalid job');
  }
}
async function referenceBoard(images: Buffer[]) {
  if (images.length === 1) return imageUri(images[0]!);
  const columns = Math.ceil(Math.sqrt(images.length));
  const size = Math.min(896, Math.floor(3072 / columns));
  return imageUri(await contactSheet(images, columns, size, size));
}

// Serialize work per workspace. Persist each delivered view before moving on.
const tails = new Map<string, Promise<void>>();
export async function enqueueStudio(entity: string, request: StudioAction) {
  const old =
    request.op === 'retry' ? await task(entity, request.id) : undefined;
  if (old && old.state !== 'failed')
    invalid('Only failed tasks can be retried.');
  const a = old?.request ?? request;
  // Reject invalid group references before queuing a comparison.
  if (a.op === 'lineup') {
    const group = await lookup<Entry>(entity, 'entry', a.group);
    if (group.kind !== 'group') invalid('Select a named group.');
  }
  const analysis =
    a.op === 'import'
      ? await lookup<Entry>(entity, 'entry', a.analysis)
      : undefined;
  if (analysis && analysis.kind !== 'analysis')
    invalid('Select a valid outfit analysis.');
  const cost = Math.max(
    0,
    studioCost(a, analysis ? [analysis] : []) - (old?.completed ?? 0)
  );
  const t: Task = {
    id: uid(),
    state: 'pending',
    action: a.op,
    request: a,
    cost,
    spent: 0,
    completed: old?.completed ?? 0,
    cache: old?.cache ?? {},
    target: old?.target ?? uid(),
  };
  const key = 'studio:' + t.id;
  if (cost && !(await reserveCredits(entity, cost, key)).success)
    throw new HttpError(402, 'Insufficient credits. Required: ' + cost);
  try {
    await put(entity, 'job', t.id, t);
  } catch (err) {
    if (cost) await releaseCredits(entity, cost, key);
    throw err;
  }
  const next = (tails.get(entity) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      try {
        t.state = 'running';
        await put(entity, 'job', t.id, t);
        t.result = await runStudio(entity, t);
        t.state = 'done';
        // Large input data is already stored with the approved item. Drop duplicate
        // source data from successful jobs, but keep it for resumable failures.
        if (t.request.op === 'piece' || t.request.op === 'analyze')
          delete t.request.image;
      } catch (err) {
        t.state = 'failed';
        t.error =
          err instanceof HttpError ||
          (err instanceof Error && err.constructor === Error)
            ? err.message.slice(0, 1600)
            : 'Rendering failed. Check provider configuration and inputs.';
      }
      await settle(entity, t);
    })
    .finally(() => {
      if (tails.get(entity) === next) tails.delete(entity);
    });
  tails.set(entity, next);
  void next.catch((err) =>
    console.error('Studio settlement failed', t.id, err)
  );
  return publicJob(t);
}
async function settle(entity: string, t: Task) {
  if (t.cost > t.spent)
    await releaseCredits(entity, t.cost - t.spent, 'studio:' + t.id);
  await put(entity, 'job', t.id, t);
}
export async function recoverStudio() {
  const sql = getClient();
  const rows =
    await sql`select entity_id,data from studio_records where type='job' and data->>'state' in ('pending','running')`;
  for (const r of rows)
    await settle(r.entity_id, {
      ...r.data,
      state: 'failed',
      error: 'Server restarted. Retry to reuse completed views.',
    });
}
