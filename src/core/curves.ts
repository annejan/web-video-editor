/** Tone curves: smooth between their points, without ever bending the other way between two of them. */
import type { CurvePoint } from './types';

export const MAX_CURVE_POINTS = 32;
/** Points stay this far apart, one step of 8 bits. */
export const CURVE_STEP = 1 / 255;

/** From black to white: changes nothing. */
export const straightCurve = (): CurvePoint[] => [{ x: 0, y: 0 }, { x: 1, y: 1 }];

export const isStraight = (points: readonly CurvePoint[]): boolean =>
  points[0]?.x === 0 && points.at(-1)?.x === 1 && points.every((p) => p.x === p.y);

const clamp = (v: number, low = 0, high = 1): number => Math.min(high, Math.max(low, v));

/** Slopes in the points after Steffen (1990): the curve has no peak or dip outside the points themselves. */
function slopes(points: readonly CurvePoint[]): number[] {
  const secants = points.slice(1).map((p, i) => (p.y - points[i]!.y) / (p.x - points[i]!.x));
  const inner = secants.slice(1).map((after, i) => {
    const before = secants[i]!;
    const h0 = points[i + 1]!.x - points[i]!.x;
    const h1 = points[i + 2]!.x - points[i + 1]!.x;
    const parabola = (before * h1 + after * h0) / (h0 + h1);
    return (Math.sign(before) + Math.sign(after)) * Math.min(Math.abs(before), Math.abs(after), Math.abs(parabola) / 2);
  });
  const first = secants[0]!;
  const last = secants.at(-1)!;
  return [inner.length ? (3 * first - inner[0]!) / 2 : first, ...inner, inner.length ? (3 * last - inner.at(-1)!) / 2 : last];
}

/** The curve as a function. It runs level before its first point and after its last one. */
export function curveFunction(points: readonly CurvePoint[]): (x: number) => number {
  if (points.length < 2) return (x) => points[0]?.y ?? x;
  const m = slopes(points);
  return (x) => {
    if (x <= points[0]!.x) return points[0]!.y;
    if (x >= points.at(-1)!.x) return points.at(-1)!.y;
    const i = points.findLastIndex((p) => p.x <= x);
    const from = points[i]!;
    const to = points[i + 1]!;
    const h = to.x - from.x;
    const t = (x - from.x) / h;
    const u = 1 - t;
    return clamp(u * u * (1 + 2 * t) * from.y + t * t * (1 + 2 * u) * to.y + u * t * h * (u * m[i]! - t * m[i + 1]!));
  };
}

/** Every level of 8 bits falls on an entry, so there it is exact. */
export const CURVE_ENTRIES = 255 * 4 + 1;

/** Red, green and blue for every entry: the channel's own curve and then the master curve. */
export function curveTable(curves: Readonly<Record<string, readonly CurvePoint[]>>): Float32Array<ArrayBuffer> {
  const read = (key: string) => curveFunction(curves[key] ?? straightCurve());
  const master = read('master');
  const channels = ['red', 'green', 'blue'].map(read);
  const table = new Float32Array(CURVE_ENTRIES * 3);
  for (let i = 0; i < CURVE_ENTRIES; i++) {
    channels.forEach((channel, c) => { table[i * 3 + c] = master(channel(i / (CURVE_ENTRIES - 1))); });
  }
  return table;
}

/* ---------- editing ---------- */

const tidy = (v: number): number => Math.round(clamp(v) * 1e4) / 1e4;

/** Adds a point, by default on the curve. The same points come back when there is no room for it. */
export function addCurvePoint(points: CurvePoint[], x: number, y: number = curveFunction(points)(x)): CurvePoint[] {
  const point = { x: tidy(x), y: tidy(y) };
  if (points.length >= MAX_CURVE_POINTS || points.some((p) => Math.abs(p.x - point.x) < CURVE_STEP * 0.99)) return points;
  return [...points, point].sort((a, b) => a.x - b.x);
}

/** Moves a point as far as its neighbours allow. */
export function moveCurvePoint(points: CurvePoint[], index: number, x: number, y: number): CurvePoint[] {
  const old = points[index];
  if (!old || !Number.isFinite(x) || !Number.isFinite(y)) return points;
  const low = index === 0 ? 0 : points[index - 1]!.x + CURVE_STEP;
  const high = index === points.length - 1 ? 1 : points[index + 1]!.x - CURVE_STEP;
  // Between two neighbours that are close together there is nowhere to go.
  const next = { x: low > high ? old.x : tidy(clamp(x, low, high)), y: tidy(y) };
  return next.x === old.x && next.y === old.y ? points : points.with(index, next);
}

/** The first and the last point stay: without them the curve would have no beginning or end. */
export const isRemovable = (points: readonly CurvePoint[], index: number): boolean => index > 0 && index < points.length - 1;

export const removeCurvePoint = (points: CurvePoint[], index: number): CurvePoint[] =>
  (isRemovable(points, index) ? points.toSpliced(index, 1) : points);

/** The middle of the widest gap: where a point that is asked for without a place is of most use. */
export function widestGap(points: readonly CurvePoint[]): number {
  let best = 0;
  let width = -1;
  points.slice(1).forEach((p, i) => {
    const gap = p.x - points[i]!.x;
    if (gap > width + 1e-9) [width, best] = [gap, points[i]!.x + gap / 2];
  });
  return best;
}
