import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import {
  directions,
  effectiveHeight,
  outfitProblem,
  studioAction,
  type StudioEntry,
} from '@sudobility/characterbuilder_types';
import {
  placement,
  estimateAnchors,
  contactSheet,
  lineup,
} from './composition';
import { matchingSheet } from './studio';

describe('studio geometry', () => {
  it.runIf(process.env.STUDIO_LARGE_EXPORTS === '1')(
    'renders high-resolution body PNGs and thumbnails',
    async () => {
      const tile = await sharp({
        create: { width: 72, height: 126, channels: 3, background: 'navy' },
      })
        .png()
        .toBuffer();
      for (const width of [4096, 8192, 16384]) {
        const h = Math.round((width / 4) * 1.7);
        const png = await contactSheet(
          directions.map(() => tile),
          4,
          width / 4,
          h
        );
        expect(await sharp(png).metadata()).toMatchObject({
          width,
          height: 2 * h,
        });
        expect(
          (
            await sharp(png)
              .resize(640, 640, { fit: 'inside' })
              .png()
              .toBuffer()
          ).length
        ).toBeGreaterThan(0);
      }
    },
    120000
  );
  it('uses physical height at the crown, excludes hats and aligns feet', async () => {
    const subject = {
      pixels: 1000,
      width: 420,
      anchors: { crown: 0.15, floor: 0.95 },
    };
    const a = effectiveHeight({ height: { value: 180, unit: 'cm' } }, [
      {
        slot: 'Shoes',
        name: 'Sneakers',
        description: '',
        tags: '',
        estimateCm: 2,
      },
    ]);
    const b = effectiveHeight({ height: { value: 175, unit: 'cm' } }, [
      {
        slot: 'Shoes',
        name: 'Heels',
        description: '',
        tags: '',
        estimateCm: 6,
        lift: { unit: 'cm', value: 10 },
      },
    ]);
    expect([a, b]).toEqual([182, 185]);
    const { tiles, scale, baseline } = placement(
      [
        { ...subject, height: a },
        { ...subject, height: b },
      ],
      8192
    );
    for (const t of tiles)
      expect(Math.abs(t.top + 0.95 * t.height - baseline)).toBeLessThan(1);
    const [first, second] = tiles.map((t) => t.top + 0.15 * t.height);
    expect(Math.abs(first! - second! - 3 * scale)).toBeLessThan(1);
    expect(
      effectiveHeight({ height: { unit: 'in', value: 63.25 } }, [])
    ).toBeCloseTo(160.655);
    expect(() => effectiveHeight({ height: null }, [])).toThrow();
  });
  it('rejects incomplete, duplicate, wrong outfit or posture', () => {
    const c = { id: 'a', kind: 'human', name: 'Person' } as const;
    const e: StudioEntry = {
      id: 's',
      kind: 'body',
      name: 'A',
      character: 'a',
      outfit: 'b',
      pose: 'human',
      views: Object.fromEntries(directions.map((d) => [d, d])),
    };
    expect(matchingSheet([e], c as never, 'b')).toBe(e);
    expect(() => matchingSheet([e], c as never, 'c')).toThrow();
    expect(() =>
      matchingSheet([{ ...e, pose: 'sitting dog' }], c as never, 'b')
    ).toThrow();
    for (const views of [
      { front: 'f' },
      Object.fromEntries(directions.slice(1).map((d) => [d, d])),
      { ...e.views, front: 'back' },
    ])
      expect(() => matchingSheet([{ ...e, views }], c as never, 'b')).toThrow();
  });
  it('does not invent clothing and requires adequate coverage', () => {
    const p = (slot: string) => ({
      slot,
      name: slot,
      description: '',
      tags: '',
    });
    const c = { kind: 'human', spec: { sex: 'female' } } as const;
    expect(outfitProblem([p('Swimwear')], c)).toBeUndefined();
    expect(
      outfitProblem([p('Jacket'), p('Socks'), p('Shoes'), p('Bottom')], c)
    ).toBeUndefined();
    expect(outfitProblem([p('Jacket'), p('Shoes')], c)).toMatch(/coverage/);
    expect(
      outfitProblem([p('Bra')], { kind: 'human', spec: { sex: 'male' } })
    ).toMatch(/female/);
    expect(outfitProblem([p('Ensemble'), p('Jacket')])).toMatch(/conflicts/);
    expect(
      studioAction.safeParse({
        op: 'anchors',
        sheet: 'x',
        anchors: { crown: 0.9, floor: 0.2 },
      }).success
    ).toBe(false);
  });
  it('outputs one 4 × 2 PNG in direction order and a clean lineup', async () => {
    const image = await sharp({
      create: { width: 80, height: 160, channels: 3, background: 'black' },
    })
      .extend({ top: 20, bottom: 20, left: 10, right: 10, background: 'white' })
      .png()
      .toBuffer();
    const anchors = await estimateAnchors(image);
    expect(anchors.crown).toBeCloseTo(0.1, 1);
    const out = await lineup(
      [
        { image, anchors, height: 182 },
        { image, anchors, height: 185 },
      ],
      1600
    );
    expect((await sharp(out).metadata()).width).toBe(1600);
    const sheet = await contactSheet(
      directions.map(() => image),
      4,
      128,
      256
    );
    expect(await sharp(sheet).metadata()).toMatchObject({
      width: 512,
      height: 512,
      format: 'png',
    });
  });
});
