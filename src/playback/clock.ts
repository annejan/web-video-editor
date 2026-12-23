/** Beyond this the source has jumped or stalled, and smoothing would only hide it. */
const SNAP = 0.08;
/** Going back that far is made up for by running slower. Sound devices correct their delay just after the start. */
const SLOW_DOWN = 0.4;

/**
 * Follows a time source that advances in steps, as AudioContext.currentTime does (one hardware buffer at a time),
 * and gives an even time in between, which never runs backwards.
 */
export class Clock {
  private offset: number | null = null;
  private last = -Infinity;

  /** Without a source this is a plain stopwatch: `origin` seconds now, advancing at `rate`. */
  constructor(private readonly source: (() => number) | null, private readonly origin = 0, private readonly rate = 1) {
    if (!source) this.offset = performance.now() / 1000;
  }

  now(): number {
    const real = performance.now() / 1000;
    if (!this.source) return this.origin + (real - this.offset!) * this.rate;
    const measured = this.source() - real;
    const change = this.offset === null ? Infinity : measured - this.offset;
    if (change > SNAP || change < -SLOW_DOWN) this.offset = measured;
    else this.offset! += change * 0.05;
    this.last = Math.max(this.last, real + this.offset!);
    return this.last;
  }
}
