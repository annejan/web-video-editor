import { describe, expect, it } from 'vitest';
import { type Affine, placeBox } from '../../src/render/geometry';
import { chooseRegion, visibleArea } from '../../src/render/region';

const FRAME = { width: 1920, height: 1080 };
const LIMIT = { pixels: 4 * 1920 * 1080, side: 8192 };
const placed = (box: { width: number; height: number }, at: Partial<{ x: number; y: number; scale: number; rotation: number }>): Affine =>
  placeBox(box, { x: 0, y: 0, scale: 1, rotation: 0, ...at }, FRAME, FRAME);

describe('visibleArea', () => {
  const photo = { width: 6000, height: 4000 };

  it('is the frame around the centre of a large picture', () => {
    const area = visibleArea(placed(photo, {}), photo, FRAME)!;
    expect(area.left).toBeCloseTo(2040);
    expect(area.right).toBeCloseTo(3960);
    expect(area.top).toBeCloseTo(1460);
    expect(area.bottom).toBeCloseTo(2540);
  });

  it('moves against the clip, shrinks with its scale and turns with it', () => {
    const moved = visibleArea(placed(photo, { x: 100, scale: 2 }), photo, FRAME)!;
    expect(moved.left).toBeCloseTo(3000 - (960 + 100) / 2);
    expect(moved.right).toBeCloseTo(3000 + (960 - 100) / 2);
    const turned = visibleArea(placed(photo, { rotation: 90 }), photo, FRAME)!;
    expect(turned.right - turned.left).toBeCloseTo(1080);
    expect(turned.bottom - turned.top).toBeCloseTo(1920);
  });

  it('has no answer for a picture without extent', () => {
    expect(visibleArea(placed(photo, { scale: 0 }), photo, FRAME)).toBeNull();
  });
});

describe('chooseRegion', () => {
  it('takes all of a picture that is small enough', () => {
    const area = { left: 500, top: 0, right: 600, bottom: 100 };
    expect(chooseRegion(FRAME, FRAME, area, LIMIT)).toEqual({ full: FRAME, x: 0, y: 0, ...FRAME });
  });

  it('keeps the resolution of a large picture and covers the area with room to spare', () => {
    const photo = { width: 6000, height: 4000 };
    for (let left = 0; left <= 4080; left += 77.3) {
      const r = chooseRegion(photo, photo, { left, top: 1460, right: left + 1920, bottom: 2540 }, LIMIT)!;
      expect(r.full).toEqual(photo);
      expect(r.x).toBeLessThanOrEqual(Math.max(0, left - 2));
      expect(r.x + r.width).toBeGreaterThanOrEqual(Math.min(6000, left + 1922));
      expect(r.width * r.height).toBeLessThan(LIMIT.pixels);
      expect(r.x % 128).toBe(0);
    }
  });

  it('has the same size wherever it lies, so that a pan does not need new memory for every frame', () => {
    const strip = { width: 20000, height: 1000 };
    const sizes = new Set<number>();
    for (let left = 200; left < 17000; left += 13.7) {
      sizes.add(chooseRegion(strip, strip, { left, top: 0, right: left + 1916, bottom: 1000 }, LIMIT)!.width);
    }
    expect(sizes.size).toBe(1);
  });

  it('lowers the resolution only when even the visible part is too large', () => {
    const huge = { width: 40000, height: 40000 };
    const r = chooseRegion(huge, huge, { left: 0, top: 0, right: 40000, bottom: 40000 }, LIMIT)!;
    expect(r.width * r.height).toBeLessThanOrEqual(LIMIT.pixels * 1.01);
    expect(r).toMatchObject({ x: 0, y: 0, width: r.full.width, height: r.full.height });
    const thin = { width: 100000, height: 10 };
    expect(chooseRegion(thin, thin, { left: 0, top: 0, right: 100000, bottom: 10 }, LIMIT)!.width).toBeLessThanOrEqual(8192);
  });

  it('is null beside the picture', () => {
    expect(chooseRegion(FRAME, FRAME, { left: 2000, top: 0, right: 3000, bottom: 100 }, LIMIT)).toBeNull();
    expect(chooseRegion(FRAME, FRAME, { left: 0, top: -100, right: 100, bottom: -5 }, LIMIT)).toBeNull();
  });
});
