import type { Pace } from '../core/contracts';
import type { Decoded } from './decode-run';
import { type Grid, Passage, type PassageOwner, type Shown } from './passage';

/**
 * Passages whose decoders are on the way to them at the same time, and all passages that are open. Beyond the first one
 * they are ready before they are needed, for the last ones before a key frame take much longer than the first ones after.
 */
const AT_ONCE = 2;
const MOST_OPEN = 4;
/**
 * The share of all pictures that one passage may take. The rest is for the next one, while this one is being shown. An
 * export does not mind waiting, and longer passages decode less twice.
 */
const SHARE = 0.6;
const SHARE_IN_EXPORT = 0.85;
/** A passage that is irregular may hold this many times its share. */
const SURPLUS = 1.5;
/** Pictures that are kept after they were shown, for steps back. An export makes none. */
const MOST_BEHIND = 8;
const SHARE_BEHIND = 0.1;
/** A passage that would begin this close after a key frame, as a share of its length, begins there. */
const NEAR_KEY = 1 / 3;
/** For playback that decoding cannot keep up with, all but one in so many pictures are left out at most. */
const MOST_LEFT_OUT = 12;
/** The part of the time that decoding may take, so that a busy moment does no harm. */
const LOAD = 0.75;
/** Pictures that have to be decoded before the speed of a decoder can be told from it. */
const ENOUGH_TO_TELL = 20;
/** Seconds after the first time asked for that decoding ends. */
const EDGE = 1e-4;

export interface BackwardSource<P> {
  /** The pictures shown in [from, to), in order. */
  open(from: number, to: number): AsyncGenerator<P, void, unknown>;
  /** Time stamp of the key frame that decoding has to start at for the picture at `t`; null if there is none before it. */
  keyBefore(t: number): Promise<number | null>;
  /** Pictures that may be held in all. */
  room(): number;
  /** Told of every picture that is kept, before `room` is asked again. */
  seen(picture: P): void;
}

/**
 * A film from its end to its start. A decoder only goes forward from a key frame, and there can be hundreds of pictures
 * between two of those. So the film is cut into passages of as many pictures as may be held. For each one decoding starts
 * at the key frame before it, and what comes before the passage is thrown away at once. The longer the passages, the
 * less is decoded more than once. While one is shown, the ones before it are decoded side by side.
 */
export class BackwardRun<P extends Decoded> implements PassageOwner<P> {
  position = Infinity;
  /** Those shown first come first. */
  private passages: Passage<P>[] = [];
  private pace: Pace = { step: 0 };
  /** Pictures decoded in a second; 0 while that is not known. */
  private speed = 0;
  /** Passages that have told what they can about the film and the decoder. */
  private readonly learnt = new WeakSet<Passage<P>>();
  private planning = false;
  private closed = false;
  private wake: (() => void)[] = [];

  /** `pictureSeconds` is how long a picture lasts, about. */
  constructor(private readonly source: BackwardSource<P>, private pictureSeconds: number) {}

  /** Decodes the passage that ends at `t`, and no more before the first read(). */
  async prime(t: number, pace: Pace): Promise<void> {
    if (this.has(t)) return;
    this.pace = pace;
    this.moveTo(t);
    if (!this.passages.some((p) => p.covers(t))) {
      this.closeAll();
      await this.plan();
    }
    while (!this.closed) {
      const passage = this.passages.find((p) => p.covers(t));
      if (!passage || passage.done || passage.failure) return;
      await this.turn();
    }
  }

  /** Whether the right picture for `t` is in hand. */
  has(t: number): boolean {
    return this.passages.some((p) => p.covers(t) && p.find(t)?.exact);
  }

  /**
   * The picture shown at `t`; null if there is none or the run was closed. It belongs to the run, until the next read().
   * For playback, or once `hurry` is aborted, it can be one from close by.
   */
  async read(t: number, pace: Pace, hurry?: AbortSignal): Promise<Shown<P> | null> {
    this.pace = pace;
    this.moveTo(t);
    const rush = (): void => this.changed();
    hurry?.addEventListener('abort', rush);
    let restarted = false;
    try {
      while (!this.closed) {
        const passage = this.passages.find((p) => p.covers(t));
        const shown = passage?.find(t);
        if (shown === null) return null;
        if (shown && (shown.exact || restarted || pace.live)) {
          void this.lookAhead();
          return shown;
        }
        if (passage?.failure) throw passage.failure.error;
        const nearest = hurry?.aborted ? this.passages.find((p) => p.size > 0)?.nearest() : null;
        if (nearest) return nearest;
        if (passage && !shown) {
          await this.turn();
          continue;
        }
        // Pictures that a full passage had to drop leave a gap, which is filled. Otherwise this is a jump, or a picture
        // that was left out because it was not expected to be needed.
        if (passage || !this.isGap(t)) this.closeAll();
        await this.plan();
        restarted = this.passages.length > 0;
      }
      return null;
    } finally {
      hurry?.removeEventListener('abort', rush);
    }
  }

  close(): void {
    this.closed = true;
    this.closeAll();
    this.changed();
  }

  limit(): number {
    return Math.min(this.source.room(), Math.floor(this.share() * SURPLUS));
  }

  behind(): number {
    return this.pace.live === undefined ? 0 : Math.min(MOST_BEHIND, Math.floor(this.limit() * SHARE_BEHIND));
  }

  /** What is shown first has the first right to the room there is. */
  mayGrow(passage: Passage<P>): boolean {
    let taken = passage.size + 1;
    for (const before of this.passages) {
      if (before === passage) break;
      taken += before.done ? before.size : Math.max(this.share(), before.size);
    }
    return passage === this.passages[0] || taken <= this.source.room();
  }

  turn(): Promise<void> {
    return new Promise((resolve) => this.wake.push(resolve));
  }

  took(picture: P): void {
    this.source.seen(picture);
  }

  changed(): void {
    for (const resolve of this.wake.splice(0)) resolve();
  }

  private share(): number {
    return Math.max(1, Math.floor(this.source.room() * (this.pace.live === undefined ? SHARE_IN_EXPORT : SHARE)));
  }

  private moveTo(t: number): void {
    this.position = t;
    this.passages = this.passages.filter((p) => {
      if (p.from > t) {
        p.close();
        return false;
      }
      p.release(t);
      return true;
    });
    this.changed();
  }

  private closeAll(): void {
    for (const passage of this.passages.splice(0)) passage.close();
  }

  /** Not before the first passage is there, which would take longer with others at the same time. */
  private async lookAhead(): Promise<void> {
    if (this.planning) return;
    this.planning = true;
    try {
      while (!this.closed && this.wantsMore()) {
        this.learn();
        await this.plan();
      }
    } catch {
      // Reported when a picture is asked for that needs it.
    } finally {
      this.planning = false;
    }
  }

  private wantsMore(): boolean {
    const { passages } = this;
    if (!passages[0]?.done || passages.filter((p) => p.count === 0 && !p.done && !p.failure).length >= AT_ONCE) return false;
    return this.nextPlace() < passages.length || (passages.length < MOST_OPEN && passages.at(-1)!.from !== -Infinity);
  }

  /** Whether the passage that is next begins shortly before `t`, and nothing covers what is in between. */
  private isGap(t: number): boolean {
    const next = this.passages[0];
    return next !== undefined && t >= next.to && t - next.to < this.share() * Math.max(this.pictureSeconds, Math.abs(this.pace.step));
  }

  /**
   * The place in the list for the next passage: after the last one, unless one that is done had to drop pictures that
   * the one after it does not have either.
   */
  private nextPlace(): number {
    const { passages, position } = this;
    if (passages[0] && position >= passages[0].to) return 0;
    const dropped = passages.findIndex((p, i) => p.done && i + 1 < passages.length && passages[i + 1]!.to < p.from);
    return dropped < 0 ? passages.length : dropped + 1;
  }

  /** Opens the passage that is wanted next. */
  private async plan(): Promise<void> {
    const place = this.nextPlace();
    const after = this.passages[place - 1];
    const next = this.passages[place];
    const { position } = this;
    const to = after?.from ?? position + EDGE;
    const share = this.share();
    const step = Math.abs(this.pace.step);
    // A clip at a higher speed leaves out pictures anyway. A little faster than one by one, and all are kept.
    const every = Math.max(this.pictureSeconds, step);
    const leaveOut = await this.howManyToLeaveOut(to, share * every);
    const spacing = leaveOut > 1 ? leaveOut * every : step > 1.5 * this.pictureSeconds ? step : 0;
    const length = share * leaveOut * every;
    const key = await this.source.keyBefore(to - length);
    const nearKey = key !== null && to - length - key < length * NEAR_KEY;
    // The first picture of the film also stands for the time before it.
    const isFirst = key === null || (nearKey && (await this.source.keyBefore(key - EDGE)) === null);
    const from = Math.max(next?.to ?? -Infinity, isFirst ? -Infinity : nearKey ? key : to - length);
    if (this.closed || this.nextPlace() !== place || this.passages[place - 1] !== after || this.passages[place] !== next) return;
    if (!after && this.position !== position) return;
    const grid: Grid | null = spacing > 0 ? { base: this.position, spacing } : null;
    this.passages.splice(place, 0, new Passage(this.source.open(from, to), key ?? from, from, to, grid, this));
  }

  /** 1 when decoding can keep up with playback, 2 when every other picture has to be left out, and so on. */
  private async howManyToLeaveOut(to: number, length: number): Promise<number> {
    const { live } = this.pace;
    if (!live || this.speed === 0) return 1;
    const key = await this.source.keyBefore(to - length);
    const seconds = (key === null ? length : to - key) / this.pictureSeconds / this.speed;
    const time = (length / Math.abs(live)) * AT_ONCE * LOAD;
    return Math.min(MOST_LEFT_OUT, Math.max(1, Math.ceil(seconds / time)));
  }

  private learn(): void {
    for (const passage of this.passages) {
      if (!passage.done || this.learnt.has(passage)) continue;
      this.learnt.add(passage);
      const { count, firstTime, lastTime, key, wait } = passage;
      if (count > 1) this.pictureSeconds = Math.max(1e-3, (lastTime - firstTime) / (count - 1));
      const passed = (firstTime - key) / this.pictureSeconds;
      if (!(passed >= ENOUGH_TO_TELL && passed < Infinity)) continue;
      const speed = passed / (Math.max(1, wait) / 1000);
      this.speed = this.speed === 0 ? speed : (this.speed + speed) / 2;
    }
  }
}
