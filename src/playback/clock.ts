/** Beyond this the source has jumped or stalled, and smoothing would only hide it. */
const SNAP = 0.08;

/**
 * Follows a time source that advances in steps, as AudioContext.currentTime does (one hardware buffer at a time),
 * and gives an even time in between.
 */
export class Clock {
  private offset: number | null = null;

  /** Without a source this is a plain stopwatch: `origin` seconds now, advancing at `rate`. */
  constructor(private readonly source: (() => number) | null, private readonly origin = 0, private readonly rate = 1) {
    if (!source) this.offset = performance.now() / 1000;
  }

  now(): number {
    const real = performance.now() / 1000;
    if (!this.source) return this.origin + (real - this.offset!) * this.rate;
    const measured = this.source() - real;
    if (this.offset === null || Math.abs(measured - this.offset) > SNAP) this.offset = measured;
    else this.offset += (measured - this.offset) * 0.05;
    return real + this.offset;
  }
}
