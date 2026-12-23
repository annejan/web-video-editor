import { formatTimecode } from '../../core/time';
import type { Rational } from '../../core/types';

const LABEL_SPACE = 92;
const TICK_SPACE = 7;
const SECONDS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 18000, 36000];

export interface TickPlan {
  /** Frames between labelled ticks. */
  major: number;
  /** Small ticks between two labels. */
  divisions: number;
}

/** Steps that people count in: whole parts of a second, then seconds and minutes. */
export function planTicks(zoom: number, fps: Rational): TickPlan {
  const base = Math.max(1, Math.round(fps.num / fps.den));
  const parts = [1, 2, 5, 10, 15, 20, 30].filter((n) => n < base && base % n === 0);
  const steps = [...parts, ...SECONDS.map((s) => s * base)];
  const major = steps.find((s) => s * zoom >= LABEL_SPACE) ?? steps.at(-1)! * Math.ceil(LABEL_SPACE / (steps.at(-1)! * zoom));
  const candidates = [10, 6, 5, 4, 3, 2].filter((n) => major % n === 0 && (major * zoom) / n >= TICK_SPACE);
  // Below a second, a tick for every frame when they fit.
  const divisions = major <= base && zoom >= TICK_SPACE ? major : candidates[0] ?? 1;
  return { major, divisions };
}

export interface RulerColors {
  text: string;
  tick: string;
  minor: string;
}

export interface RulerView {
  width: number;
  height: number;
  scroll: number;
  zoom: number;
  fps: Rational;
}

export function drawTicks(ctx: CanvasRenderingContext2D, v: RulerView, colors: RulerColors): void {
  const { width, height, scroll, zoom, fps } = v;
  const { major, divisions } = planTicks(zoom, fps);
  const minor = major / divisions;
  ctx.clearRect(0, 0, width, height);
  ctx.font = '10.5px system-ui, sans-serif';
  ctx.textBaseline = 'alphabetic';
  const labelRoom = LABEL_SPACE;
  for (let i = Math.floor((scroll - labelRoom) / (minor * zoom)); ; i++) {
    if (i < 0) continue;
    const frame = i * minor;
    const x = Math.round(frame * zoom) - scroll;
    if (x > width) break;
    const isMajor = i % divisions === 0;
    const isMiddle = divisions % 2 === 0 && i % (divisions / 2) === 0;
    ctx.fillStyle = isMajor ? colors.tick : colors.minor;
    const h = isMajor ? height - 15 : isMiddle ? 9 : 5;
    ctx.fillRect(x, height - h, 1, h);
    if (isMajor) {
      ctx.fillStyle = colors.text;
      ctx.fillText(formatTimecode(frame, fps), x + 4, 11);
    }
  }
}
