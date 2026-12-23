/** What a run needs to know of a decoded picture. */
export interface Decoded {
  /** Container seconds. */
  readonly timestamp: number;
  close(): void;
}

export interface RunLimits {
  /** Pictures kept before the one that was asked for last. */
  behind: number;
  /** Pictures decoded ahead of it. */
  ahead: number;
}

/**
 * Hardware decoders own few pictures and stop when all are in use. A decoder that is silent for this many milliseconds
 * may be waiting for ours.
 */
const STALLED = 300;
/** With this many pictures in hand there is no hurry, so a silent decoder is left alone. */
const ENOUGH_AHEAD = 3;

/**
 * One decoder running forward from a key frame, and the pictures around the place where it is read. It decodes ahead
 * by itself until its limit is reached, so that a decoder that pauses for a moment is not noticed.
 */
export class DecodeRun<P extends Decoded> {
  private readonly pictures: P[] = [];
  private position: number;
  private pumping = false;
  private ended = false;
  private closed = false;
  private failure: { error: unknown } | null = null;
  /** Whether a picture was dropped at the front. */
  private trimmed = false;
  /** Lowered when the decoder turns out to need its pictures back. */
  private mostBehind = Infinity;
  private wake: (() => void)[] = [];

  /** `from` is where `source` begins; -Infinity for the start of the file, whose first picture also stands for all before it. */
  constructor(private readonly source: AsyncGenerator<P, void, unknown>, private readonly from: number, private limits: RunLimits) {
    this.position = from;
  }

  get failed(): boolean {
    return this.failure !== null;
  }

  /** The earliest time that can still be answered. */
  get earliest(): number {
    return this.trimmed ? this.pictures[0]?.timestamp ?? Infinity : this.from;
  }

  /** How far decoding has come. */
  get reached(): number {
    return this.pictures.at(-1)?.timestamp ?? this.from;
  }

  /** Whether the picture for `t` is in hand. */
  has(t: number): boolean {
    return this.find(t) !== undefined;
  }

  /** When the picture for `t`, which must be in hand, makes way for the next one. */
  endOf(t: number): number {
    return this.pictures[Math.max(0, this.indexAt(t)) + 1]?.timestamp ?? Infinity;
  }

  /** Pictures in hand before the one for `t`. */
  countBefore(t: number): number {
    return Math.max(0, this.indexAt(t));
  }

  setLimits(limits: RunLimits): void {
    this.limits = limits;
  }

  /**
   * Moves to `t` and gives the picture shown then; null if there is none or the run was closed. `t` must not lie before
   * `earliest`. After `hurry` is aborted, the nearest picture so far is good enough. The picture belongs to the run.
   */
  async read(t: number, hurry?: AbortSignal): Promise<P | null> {
    // Running short on the way: pictures that wait here for a step back may be what the decoder is lacking.
    if (t > this.position && this.countBefore(this.position) > 0 && this.countAhead() < this.limits.ahead / 2) this.keepLessBehind(1);
    this.position = t;
    this.trim();
    void this.pump();
    const rush = (): void => this.signal();
    hurry?.addEventListener('abort', rush);
    try {
      for (;;) {
        if (this.closed) return null;
        const found = this.find(t);
        if (found !== undefined) return found;
        if (this.failure) throw this.failure.error;
        const nearest = this.pictures[Math.max(0, this.indexAt(t))];
        if (hurry?.aborted && nearest) return nearest;
        await new Promise<void>((resolve) => this.wake.push(resolve));
      }
    } finally {
      hurry?.removeEventListener('abort', rush);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    void this.source.return().catch(() => undefined);
    for (const picture of this.pictures.splice(0)) picture.close();
    this.signal();
  }

  /** Index of the last picture that starts at or before `t`; -1 if there is none. */
  private indexAt(t: number): number {
    let index = this.pictures.length - 1;
    while (index >= 0 && this.pictures[index]!.timestamp > t) index--;
    return index;
  }

  /** Undefined while it is not certain. */
  private find(t: number): P | null | undefined {
    const index = this.indexAt(t);
    if (index < 0) {
      if (this.trimmed) return undefined;
      return this.pictures[0] ?? (this.ended ? null : undefined);
    }
    return index + 1 < this.pictures.length || this.ended ? this.pictures[index] : undefined;
  }

  private countAhead(): number {
    return this.pictures.length - 1 - this.indexAt(this.position);
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (!this.closed && !this.ended && !this.failure && this.countAhead() < Math.max(1, this.limits.ahead)) {
        const { done, value } = await this.pull();
        if (done) {
          this.ended = true;
        } else if (this.closed) {
          value.close();
        } else {
          this.pictures.push(value);
          this.trim();
        }
        this.signal();
      }
    } catch (error) {
      this.failure = { error };
      this.signal();
    } finally {
      this.pumping = false;
    }
  }

  private async pull(): Promise<IteratorResult<P, void>> {
    const result = this.source.next();
    // Closing the run ends the wait as well, but a silent decoder must first get its pictures back.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = (): void => {
      if (this.closed) return;
      if (this.countAhead() < ENOUGH_AHEAD) this.keepLessBehind(Math.ceil(this.indexAt(this.position) / 2));
      timer = setTimeout(check, STALLED);
    };
    if (this.pictures.length > 1) timer = setTimeout(check, STALLED);
    try {
      return await result;
    } finally {
      clearTimeout(timer);
    }
  }

  private keepLessBehind(less: number): void {
    this.mostBehind = Math.min(this.mostBehind, Math.max(0, this.indexAt(this.position) - less));
    this.trim();
  }

  private trim(): void {
    const surplus = this.indexAt(this.position) - Math.min(this.limits.behind, this.mostBehind);
    if (surplus <= 0) return;
    for (const picture of this.pictures.splice(0, surplus)) picture.close();
    this.trimmed = true;
  }

  private signal(): void {
    for (const resolve of this.wake.splice(0)) resolve();
  }
}
