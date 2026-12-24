import type { Decoded } from './decode-run';

/** Room for the rounding of times, in seconds. */
const ROUNDING = 1e-5;

/** The times that will be asked for: `base` and every `spacing` seconds from there. */
export interface Grid {
  base: number;
  spacing: number;
}

export interface Shown<P> {
  picture: P;
  /** When the next picture takes its place. */
  until: number;
  /** False for a picture from close by, where the right one has been left out. */
  exact: boolean;
}

export interface PassageOwner<P extends Decoded> {
  /** The latest time that can still be asked for. */
  readonly position: number;
  /** Most pictures that one passage may keep. */
  limit(): number;
  /** Pictures to keep after they were shown. */
  behind(): number;
  /** Whether there is room for one more picture of this passage; else `turn` resolves when that may have changed. */
  mayGrow(passage: Passage<P>): boolean;
  turn(): Promise<void>;
  took(picture: P): void;
  changed(): void;
}

/** A stretch of a film that is decoded in one go and shown from its end to its start. */
export class Passage<P extends Decoded> {
  done = false;
  failure: { error: unknown } | null = null;
  /** Pictures that came by, kept or not, and the time stamps of the first and the last one. */
  count = 0;
  firstTime = 0;
  lastTime = 0;
  /** Milliseconds until the first picture was there. */
  wait = 0;
  /** Up to where it can still be shown: what has been shown is given back. */
  to: number;
  /** In order of time. */
  private readonly kept: { picture: P; until: number }[] = [];
  private thinned = false;
  private closed = false;

  /**
   * Shows [from, to), of which `source` gives the pictures; it has to decode from the key frame at `key` for that. With
   * a grid only those pictures are kept that are shown at one of its times.
   */
  constructor(
    private readonly source: AsyncGenerator<P, void, unknown>, readonly key: number, public from: number,
    private readonly end: number, private readonly grid: Grid | null, private readonly owner: PassageOwner<P>,
  ) {
    this.to = end;
    void this.fill();
  }

  get size(): number {
    return this.kept.length;
  }

  covers(t: number): boolean {
    return t >= this.from && t < this.to;
  }

  /** The picture for `t`; undefined while it is not certain, null if there is none. */
  find(t: number): Shown<P> | null | undefined {
    const { kept } = this;
    const index = kept.findLastIndex(({ picture }) => picture.timestamp <= t);
    const shown = kept[index];
    if (shown && (this.done || index + 1 < kept.length)) return { ...shown, exact: t < shown.until };
    if (!this.done) return undefined;
    const first = kept[0];
    return first ? { picture: first.picture, until: first.until, exact: this.from === -Infinity && !this.thinned } : null;
  }

  /** The picture nearest to the one asked for, of those that are there. */
  nearest(): Shown<P> | null {
    const last = this.kept.at(-1);
    return last ? { ...last, exact: false } : null;
  }

  /**
   * Gives back the pictures that are only shown after `t`, but for a few to step back to. The first one of a film also
   * stands for the time before it.
   */
  release(t: number): void {
    const shown = this.kept.length - this.kept.findLastIndex(({ picture }) => picture.timestamp <= t) - 1;
    const always = this.from === -Infinity ? 1 : 0;
    for (let n = Math.min(shown - this.owner.behind(), this.kept.length - always); n > 0; n--) {
      const { picture } = this.kept.pop()!;
      this.to = picture.timestamp;
      picture.close();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stop();
    for (const { picture } of this.kept.splice(0)) picture.close();
  }

  private stop(): void {
    void this.source.return().catch(() => undefined);
  }

  private async fill(): Promise<void> {
    const start = performance.now();
    try {
      while (!this.closed) {
        if (this.count > 0 && !this.owner.mayGrow(this)) {
          await this.owner.turn();
          continue;
        }
        const { done, value } = await this.source.next();
        if (done) {
          this.settle(this.end);
          break;
        }
        if (this.closed) {
          value.close();
          break;
        }
        if (this.count === 0) this.wait = performance.now() - start;
        if (!this.take(value)) {
          this.stop();
          break;
        }
        this.owner.changed();
      }
      this.done = true;
    } catch (error) {
      this.failure = { error };
    }
    this.owner.changed();
  }

  /** False when this picture and all after it come too late. */
  private take(picture: P): boolean {
    const { timestamp } = picture;
    this.settle(timestamp);
    if (this.count > 0 && timestamp > this.owner.position) {
      this.to = timestamp;
      picture.close();
      return false;
    }
    if (this.count++ === 0) this.firstTime = timestamp;
    this.lastTime = timestamp;
    this.owner.took(picture);
    this.kept.push({ picture, until: this.end });
    // A film with irregular times can have more pictures in a stretch than expected: the later ones are shown first.
    while (this.kept.length > Math.max(1, this.owner.limit())) {
      this.kept.shift()!.picture.close();
      this.from = this.kept[0]!.picture.timestamp;
    }
    return true;
  }

  /** The end of the last picture is known. If it is not on the grid it goes, except that a passage is never empty. */
  private settle(until: number): void {
    const last = this.kept.at(-1);
    if (!last) return;
    last.until = until;
    if (!this.grid || this.kept.length === 1) return;
    const { base, spacing } = this.grid;
    const latest = base - Math.ceil((base - until - ROUNDING) / spacing) * spacing;
    if (latest >= last.picture.timestamp - ROUNDING) return;
    this.kept.pop()!.picture.close();
    this.thinned = true;
  }
}
