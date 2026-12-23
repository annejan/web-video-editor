/** Which part of a picture is worked on, and how finely. Free of WebGL. Positions have y pointing down. */
import type { Affine, Size } from './geometry';

/** A rectangle by its sides. It may reach outside the picture that it belongs to. */
export interface Area {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Region {
  /** What the whole picture would measure in texels. */
  full: Size;
  /** The part that is made, in whole texels of `full`. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Parts begin at multiples of this and grow in steps of it: a moving clip does not need a target of another size for
 * every frame, and the reduced copies that large blurs and blocks are made from do not flicker.
 */
const STEP = 128;
/** Texels around the visible part for filters that look at their neighbours. */
const MARGIN = 2;

export const grow = (a: Area, by: number): Area =>
  ({ left: a.left - by, top: a.top - by, right: a.right + by, bottom: a.bottom + by });

/** Longest side that the visible part may have for its region to stay below the limit. */
export const longestPart = (side: number): number => Math.max(1, side - 2 * STEP - 2 * MARGIN);

/** The part of a box that is seen in the output, in the box's own units. `m` maps its unit square to output pixels. */
export function visibleArea(m: Affine, box: Size, output: Size): Area | null {
  const det = m.a * m.d - m.b * m.c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return null;
  const corners = [[0, 0], [output.width, 0], [0, output.height], [output.width, output.height]] as const;
  const xs = corners.map(([x, y]) => ((m.d * (x - m.e) - m.c * (y - m.f)) / det) * box.width);
  const ys = corners.map(([x, y]) => ((m.a * (y - m.f) - m.b * (x - m.e)) / det) * box.height);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}

/**
 * The whole picture at `wanted` texels where that is small enough, else the part inside `area`, given in units of the
 * box. Only if that is still too large is the resolution lowered. Null when the area lies beside the picture.
 */
export function chooseRegion(box: Size, wanted: Size, area: Area, limit: { pixels: number; side: number }): Region | null {
  const fits = wanted.width * wanted.height <= limit.pixels && Math.max(wanted.width, wanted.height) <= limit.side;
  const needed = {
    width: Math.min(wanted.width, ((area.right - area.left) * wanted.width) / box.width),
    height: Math.min(wanted.height, ((area.bottom - area.top) * wanted.height) / box.height),
  };
  const side = longestPart(limit.side);
  const factor = fits ? 1
    : Math.min(1, Math.sqrt(limit.pixels / (needed.width * needed.height)), side / needed.width, side / needed.height);
  const full = { width: Math.max(1, Math.round(wanted.width * factor)), height: Math.max(1, Math.round(wanted.height * factor)) };
  const x = span(area.left / box.width, area.right / box.width, full.width, fits);
  const y = span(area.top / box.height, area.bottom / box.height, full.height, fits);
  return x && y && { full, x: x.start, y: y.start, width: x.length, height: y.length };
}

/** `from` and `to` are shares of `length`. The result has the same length wherever it lies, except at the ends. */
function span(from: number, to: number, length: number, whole: boolean): { start: number; length: number } | null {
  const first = from * length - MARGIN;
  const last = to * length + MARGIN;
  if (!(last > 0 && first < length)) return null;
  if (whole) return { start: 0, length };
  const start = Math.floor(first / STEP) * STEP;
  const end = start + (Math.ceil((last - first) / STEP - 1e-3) + 1) * STEP;
  const inside = Math.max(0, start);
  return { start: inside, length: Math.min(length, end) - inside };
}
