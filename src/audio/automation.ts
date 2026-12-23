import type { GainPoint } from '../core/contracts';
import { evalAnimated } from '../core/evaluate';
import type { Animated, Rational } from '../core/types';

/** A value over timeline time, made of straight lines between points. */
export interface Curve {
  at(time: number): number;
  /** Points with from < time <= to, in order. Two at the same time are a jump. */
  points(from: number, to: number): { time: number; value: number }[];
}

export const constantCurve = (value: number): Curve => ({ at: () => value, points: () => [] });

/** First index whose time is greater than `time`. */
function upperBound(points: readonly { time: number }[], time: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.time <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Holds the first value before the first point and the last one after the last. */
export function pointCurve(points: readonly GainPoint[], fallback: number): Curve {
  if (points.every((p) => p.gain === points[0]!.gain)) return constantCurve(points[0]?.gain ?? fallback);
  return {
    at(time) {
      const next = upperBound(points, time);
      const a = points[next - 1];
      const b = points[next];
      if (!a) return b!.gain;
      if (!b) return a.gain;
      return a.gain + ((b.gain - a.gain) * (time - a.time)) / (b.time - a.time);
    },
    points: (from, to) => points
      .slice(upperBound(points, from), upperBound(points, to))
      .map((p) => ({ time: p.time, value: p.gain })),
  };
}

/**
 * Effect parameters: `value` turns the resolved numbers into what the audio node wants. It is sampled at every
 * project frame between the first and the last keyframe, and constant elsewhere.
 */
export function parameterCurve(
  params: readonly Animated[], clipStartFrame: number, fps: Rational, value: (numbers: number[]) => number,
): Curve {
  const seconds = fps.den / fps.num;
  const atFrame = (frame: number) => value(params.map((p) => evalAnimated(p, frame)));
  let first = Infinity;
  let last = -Infinity;
  for (const p of params) {
    if (p.keyframes.length === 0) continue;
    first = Math.min(first, p.keyframes[0]!.frame);
    last = Math.max(last, p.keyframes.at(-1)!.frame);
  }
  if (!(last > first)) return constantCurve(atFrame(Number.isFinite(first) ? first : 0));
  return {
    at: (time) => atFrame(time / seconds - clipStartFrame),
    points(from, to) {
      const lo = Math.max(first, Math.floor(from / seconds + 1e-6) + 1 - clipStartFrame);
      const hi = Math.min(last, Math.floor(to / seconds + 1e-6) - clipStartFrame);
      const out: { time: number; value: number }[] = [];
      for (let frame = lo; frame <= hi; frame++) {
        out.push({ time: (clipStartFrame + frame) * seconds, value: atFrame(frame) });
      }
      return out;
    },
  };
}

/** Writes a curve to an AudioParam piece by piece, each piece ramping on from where the previous one ended. */
export class Automation {
  /** Timeline time up to which events are written, and the curve's value there. */
  private written: number | null = null;
  private current = 0;
  private lastEvent = 0;

  constructor(
    private readonly param: AudioParam,
    private curve: Curve,
    /** Context time at which timeline time 0 reaches this parameter. */
    private readonly offset: number,
  ) {}

  /** Continues up to timeline time `to`; the first call starts at `from`. */
  extend(from: number, to: number): void {
    if (this.written === null) {
      this.written = from;
      this.set(this.curve.at(from), from);
    }
    if (to <= this.written) return;
    const points = this.curve.points(this.written, to);
    const end = this.curve.at(to);
    if (points.length > 0 || end !== this.current) {
      // A ramp starts at the previous event. After a flat stretch that lies too far back.
      if (this.lastEvent < this.written) this.set(this.current, this.written);
      for (const p of points) {
        if (p.time === this.lastEvent) this.set(p.value, p.time);
        else this.ramp(p.value, p.time);
      }
      if (this.current !== end) this.ramp(end, to);
    }
    this.written = to;
  }

  /** Takes over a changed curve from timeline time `now`, gliding for a moment so that it does not click. */
  replace(curve: Curve, now: number): void {
    const before = this.curve.at(now);
    this.curve = curve;
    if (this.written === null) return;
    const until = this.written;
    const settled = now + 0.02;
    this.param.cancelScheduledValues(Math.max(0, now + this.offset));
    this.set(before, now);
    this.ramp(curve.at(settled), settled);
    this.written = settled;
    this.extend(settled, until);
  }

  private set(value: number, time: number): void {
    this.param.setValueAtTime(value, Math.max(0, time + this.offset));
    this.current = value;
    this.lastEvent = time;
  }

  private ramp(value: number, time: number): void {
    this.param.linearRampToValueAtTime(value, Math.max(0, time + this.offset));
    this.current = value;
    this.lastEvent = time;
  }
}
