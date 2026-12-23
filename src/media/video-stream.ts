import { type VideoSample, VideoSampleSink } from 'mediabunny';
import type { DecodedFrame } from '../core/contracts';
import { admitDecoder, type DecoderOwner, releaseDecoder } from './decoder-pool';
import type { OpenMedia } from './open-media';

/**
 * Container time stamps are rounded, by up to half a millisecond in Matroska, so a request for exactly the start of a
 * frame must not give the frame before it.
 */
export const TIME_TOLERANCE = 0.0006;
/** Jumps up to this many seconds are decoded through without looking for a nearer key frame. */
const ALWAYS_SKIP = 1;
/** Seconds of decoding that a seek must save to be worth opening a new decoder. */
const MIN_SEEK_GAIN = 0.75;

interface HeldPicture {
  frame: DecodedFrame;
  /** The picture is right for container times from ≤ t < until. */
  from: number;
  until: number;
}

/** Sequential decoder for one place in one file. Calls must not overlap. All times are container time. */
export class VideoStream implements DecoderOwner {
  busy = false;
  lastUsed = 0;
  preferSoftware = false;

  private iterator: AsyncGenerator<VideoSample, void, unknown> | null = null;
  /** The first picture that is not due yet. */
  private next: VideoSample | null = null;
  private ended = false;
  private held: HeldPicture | null = null;
  /** Whether `held` is the picture right before `next`. */
  private contiguous = false;
  /** Where the current iterator was started. */
  private startedAt = 0;
  private closed = false;

  constructor(private readonly media: OpenMedia & { video: NonNullable<OpenMedia['video']> }) {}

  /** The picture shown at `time`; null if there is none or the stream was closed meanwhile. */
  async frameAt(time: number): Promise<DecodedFrame | null> {
    const t = time + TIME_TOLERANCE;
    if (this.held && t >= this.held.from && t < this.held.until) return this.held.frame;
    if (!(await this.isWithinReach(t))) this.start(t);

    let found: VideoSample | null = null;
    try {
      for (;;) {
        const sample = this.next ?? (await this.pull());
        this.next = null;
        if (this.closed) {
          sample?.close();
          break;
        }
        if (!sample) break;
        if (sample.timestamp > t && (found !== null || this.contiguous)) {
          this.next = sample;
          break;
        }
        const isFirst = sample.timestamp > t;
        found?.close();
        found = sample;
        this.contiguous = true;
        if (isFirst) {
          this.next = await this.pull();
          break;
        }
      }
      if (this.closed) return null;
      if (found) this.hold(found, t);
      if (!this.held || !this.contiguous) return null;
      this.held.until = this.next?.timestamp ?? Infinity;
      return this.held.frame;
    } catch (error) {
      this.suspend();
      throw error;
    } finally {
      found?.close();
    }
  }

  /** Gets a decoder ready to answer frameAt(time) quickly, without touching the picture that was handed out. */
  async prime(time: number): Promise<void> {
    const t = time + TIME_TOLERANCE;
    if (this.held && t >= this.held.from && t < this.held.until) return;
    if (await this.isWithinReach(t)) return;
    this.start(t);
    try {
      this.next = await this.pull();
      if (this.closed) this.dropNext();
    } catch (error) {
      this.suspend();
      throw error;
    }
  }

  suspend(): void {
    void this.iterator?.return().catch(() => undefined);
    this.iterator = null;
    this.contiguous = false;
    this.dropNext();
    releaseDecoder(this);
  }

  close(): void {
    this.closed = true;
    this.suspend();
    this.dropHeld();
  }

  private async isWithinReach(t: number): Promise<boolean> {
    if (!this.iterator || (this.ended && !this.contiguous && !this.next)) return false;
    const earliest = this.contiguous && this.held ? this.held.from : Math.min(this.startedAt, this.next?.timestamp ?? Infinity);
    if (t < earliest) return false;
    const position = this.next?.timestamp ?? (this.contiguous && this.held ? this.held.until : this.startedAt);
    if (t - position <= ALWAYS_SKIP) return true;
    const key = await this.media.video.packets.getKeyPacket(t, { metadataOnly: true });
    return !key || key.timestamp - position < MIN_SEEK_GAIN;
  }

  private start(t: number): void {
    this.suspend();
    if (this.closed) return;
    const sink = new VideoSampleSink(
      this.media.video.track, this.preferSoftware ? { hardwareAcceleration: 'prefer-software' } : undefined,
    );
    admitDecoder(this);
    this.startedAt = t;
    this.ended = false;
    // Begins with the picture that covers `t`, or with the first one if t lies before it.
    this.iterator = sink.samples(t);
  }

  private async pull(): Promise<VideoSample | null> {
    if (!this.iterator || this.ended) return null;
    const result = await this.iterator.next();
    if (!result.done) return result.value;
    this.ended = true;
    // The iterator has closed its decoder by itself.
    releaseDecoder(this);
    return null;
  }

  private hold(sample: VideoSample, t: number): void {
    const from = sample.timestamp > t ? -Infinity : sample.timestamp;
    const timestamp = sample.timestamp - this.media.origin;
    // After a seek within the same picture the consumer can keep its texture.
    if (this.held?.frame.timestamp === timestamp) {
      this.held.from = from;
      return;
    }
    const frame = toDecodedFrame(sample, timestamp);
    this.dropHeld();
    this.held = { frame, from, until: Infinity };
  }

  private dropNext(): void {
    this.next?.close();
    this.next = null;
  }

  private dropHeld(): void {
    const image = this.held?.frame.image;
    if (image && 'close' in image) image.close();
    this.held = null;
  }
}

function toDecodedFrame(sample: VideoSample, timestamp: number): DecodedFrame {
  const width = sample.displayWidth;
  const height = sample.displayHeight;
  if (!sample.flip) {
    // Shares the decoder's memory; nothing is copied.
    return { image: sample.toVideoFrame(), width, height, rotation: sample.rotation, timestamp };
  }
  // Mirrored pictures are rare (some front cameras) and DecodedFrame cannot express them, so they are drawn upright.
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas is available to turn the picture upright.');
  sample.draw(context, 0, 0, canvas.width, canvas.height);
  return { image: canvas, width, height, rotation: 0, timestamp };
}
