import { describe, expect, it } from 'vitest';
import {
  addCurvePoint, CURVE_ENTRIES, CURVE_STEP, curveFunction, curveTable, isStraight, MAX_CURVE_POINTS, moveCurvePoint, removeCurvePoint,
  straightCurve, widestGap,
} from '../../src/core/curves';
import type { CurvePoint } from '../../src/core/types';
import { deepFreeze } from './helpers';

const points = (...pairs: [number, number][]): CurvePoint[] => deepFreeze(pairs.map(([x, y]) => ({ x, y })));
const samples = Array.from({ length: 2001 }, (_, i) => i / 2000);

describe('curves', () => {
  it('goes through its points and runs level outside them', () => {
    const p = points([0.1, 0.2], [0.3, 0.7], [0.6, 0.5], [0.9, 0.95]);
    const curve = curveFunction(p);
    for (const { x, y } of p) expect(curve(x)).toBeCloseTo(y, 12);
    expect([curve(0), curve(1), curve(-5), curve(5)]).toEqual([0.2, 0.95, 0.2, 0.95]);
  });

  it('never leaves the range between two points, and rises or falls all the way', () => {
    let seed = 7;
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let run = 0; run < 300; run++) {
      let p = points([0, random()], [1, random()]);
      for (let i = 0; i < 6; i++) p = addCurvePoint(p, random(), random());
      const curve = curveFunction(p);
      for (let i = 1; i < p.length; i++) {
        const [from, to] = [p[i - 1]!, p[i]!];
        let last = from.y;
        for (let k = 1; k <= 40; k++) {
          const y = curve(from.x + ((to.x - from.x) * k) / 40);
          expect((y - last) * Math.sign(to.y - from.y)).toBeGreaterThanOrEqual(-1e-12);
          last = y;
        }
      }
    }
  });

  it('is smooth: the slope does not jump', () => {
    const curve = curveFunction(points([0, 0], [0.25, 0.1], [0.5, 0.6], [0.75, 0.9], [1, 1]));
    const slope = (x: number) => (curve(x + 1e-6) - curve(x - 1e-6)) / 2e-6;
    for (const x of [0.25, 0.5, 0.75]) expect(slope(x - 2e-6)).toBeCloseTo(slope(x + 2e-6), 3);
  });

  it('is a straight line through points on one', () => {
    for (const p of [straightCurve(), points([0, 0], [0.2, 0.2], [0.7, 0.7], [1, 1])]) {
      expect(isStraight(p)).toBe(true);
      for (const x of samples) expect(curveFunction(p)(x)).toBeCloseTo(x, 12);
    }
    expect(isStraight(points([0, 0], [0.5, 0.6], [1, 1]))).toBe(false);
    expect(isStraight(points([0.1, 0.1], [1, 1]))).toBe(false);
  });

  it('puts the master curve after that of the channel, exactly for every level of 8 bits', () => {
    const red = points([0, 0.2], [1, 0.6]);
    const master = points([0, 1], [0.4, 0.3], [1, 0]);
    const table = curveTable({ master, red });
    expect(table).toHaveLength(CURVE_ENTRIES * 3);
    for (let level = 0; level <= 255; level++) {
      const at = ((level * (CURVE_ENTRIES - 1)) / 255) * 3;
      expect(table[at]).toBeCloseTo(curveFunction(master)(curveFunction(red)(level / 255)), 6);
      expect(table[at + 1]).toBeCloseTo(curveFunction(master)(level / 255), 6);
    }
  });

  it('adds points in order, on the curve by default, as long as there is room', () => {
    const p = points([0, 0], [1, 1]);
    expect(addCurvePoint(p, 0.5, 0.25)).toEqual(points([0, 0], [0.5, 0.25], [1, 1]));
    expect(addCurvePoint(p, 0.5)[1]).toEqual({ x: 0.5, y: 0.5 });
    expect(addCurvePoint(p, 0.001)).toBe(p);
    expect(addCurvePoint(p, 0.5, 7)[1]!.y).toBe(1);
    let full: CurvePoint[] = p;
    for (let i = 0; i < 50; i++) full = addCurvePoint(full, widestGap(full));
    expect(full).toHaveLength(MAX_CURVE_POINTS);
    expect(full.every((q, i) => i === 0 || q.x > full[i - 1]!.x)).toBe(true);
  });

  it('moves points no further than their neighbours', () => {
    const p = points([0, 0], [0.5, 0.5], [1, 1]);
    expect(moveCurvePoint(p, 1, 2, 0.1)[1]!.x).toBeCloseTo(1 - CURVE_STEP, 4);
    expect(moveCurvePoint(p, 1, -2, 0.1)[1]!.x).toBeCloseTo(CURVE_STEP, 4);
    expect(moveCurvePoint(p, 0, 0.2, 0.3)[0]).toEqual({ x: 0.2, y: 0.3 });
    expect(moveCurvePoint(p, 1, 0.5, 0.5)).toBe(p);
    expect(moveCurvePoint(p, 1, NaN, 0.5)).toBe(p);
    expect(moveCurvePoint(p, 9, 0, 0)).toBe(p);
  });

  it('removes points, but not the ends', () => {
    const p = points([0, 0], [0.5, 0.5], [1, 1]);
    expect(removeCurvePoint(p, 1)).toEqual(straightCurve());
    for (const i of [0, 2, -1, 5]) expect(removeCurvePoint(p, i)).toBe(p);
  });
});
