/** Placement arithmetic, free of WebGL. Positions have y pointing down; matrices act on column vectors. */
import type { FitMode } from '../core/types';

export interface Size {
  width: number;
  height: number;
}

/** x' = a·x + c·y + e, y' = b·x + d·y + f */
export interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export type Vec2 = readonly [number, number];

/** Size in project pixels that a picture takes in the frame before the clip's own scale. */
export function fitBox(natural: Size, fit: FitMode, frame: Size): Size {
  if (fit === 'none') return { width: natural.width, height: natural.height };
  if (fit === 'stretch') return { width: frame.width, height: frame.height };
  const sx = frame.width / natural.width;
  const sy = frame.height / natural.height;
  const s = fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
  // 854x480 is not quite 16:9. Without this the frame would get a half-transparent line at its edges.
  const snap = (value: number, edge: number) => (Math.abs(value - edge) < 1 ? edge : value);
  return { width: snap(natural.width * s, frame.width), height: snap(natural.height * s, frame.height) };
}

/** Maps a picture's unit square (0,0 = top left) to output pixels: scale, rotate, translate around the centre. */
export function placeBox(
  box: Size, placement: { x: number; y: number; scale: number; rotation: number }, frame: Size, output: Size,
): Affine {
  const sx = output.width / frame.width;
  const sy = output.height / frame.height;
  const turn = ((placement.rotation % 360) + 360) % 360;
  // Exact values for right angles keep pixel-aligned pictures sharp.
  const cos = turn === 90 || turn === 270 ? 0 : Math.cos((turn * Math.PI) / 180);
  const sin = turn === 0 || turn === 180 ? 0 : Math.sin((turn * Math.PI) / 180);
  const w = box.width * placement.scale;
  const h = box.height * placement.scale;
  const a = cos * w * sx;
  const b = sin * w * sy;
  const c = -sin * h * sx;
  const d = cos * h * sy;
  return {
    a, b, c, d,
    e: (frame.width / 2 + placement.x) * sx - (a + c) / 2,
    f: (frame.height / 2 + placement.y) * sy - (b + d) / 2,
  };
}

/** Maps the unit square onto the whole of a target. */
export const fillTarget = (size: Size): Affine => ({ a: size.width, b: 0, c: 0, d: size.height, e: 0, f: 0 });

export type QuarterTurn = 0 | 90 | 180 | 270;

/**
 * Column-major 2x2 matrix that takes centred coordinates of the upright picture to centred coordinates of the
 * stored one, for a stored picture that must be turned clockwise by `rotation` to be upright.
 */
export function uprightToStored(rotation: QuarterTurn): readonly [number, number, number, number] {
  switch (rotation) {
    case 90: return [0, -1, 1, 0];
    case 180: return [-1, 0, 0, -1];
    case 270: return [0, 1, -1, 0];
    default: return [1, 0, 0, 1];
  }
}

/** How far the stored picture's coordinates move for one output pixel to the right and one down; null if degenerate. */
export function storedGradients(m: Affine, rotation: QuarterTurn): { x: Vec2; y: Vec2 } | null {
  const det = m.a * m.d - m.b * m.c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return null;
  const [r0, r1, r2, r3] = uprightToStored(rotation);
  const turn = (u: number, v: number): Vec2 => [r0 * u + r2 * v, r1 * u + r3 * v];
  return { x: turn(m.d / det, -m.b / det), y: turn(-m.c / det, m.a / det) };
}

/** #rrggbb (or #rgb) to 0..1 components; black when unreadable. */
export function parseHex(hex: string): [number, number, number] {
  const long = /^#([0-9a-f]{6})/i.exec(hex)?.[1] ?? /^#([0-9a-f]{3})$/i.exec(hex)?.[1]?.replace(/./g, '$&$&');
  if (!long) return [0, 0, 0];
  const n = Number.parseInt(long, 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
