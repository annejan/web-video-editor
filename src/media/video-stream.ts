import { type VideoSample, VideoSampleSink } from 'mediabunny';
import type { DecodedFrame, Pace } from '../core/contracts';
import { BackwardRun } from './backward-run';
import { DecodeRun, type RunLimits } from './decode-run';
import {
  admitDecoder, claimBackwards, type DecoderOwner, pictureAllowance, releaseDecoder,
} from './decoder-pool';
import type { OpenMedia } from './open-media';
import { drawable } from './transparency';

/**
 * Container time stamps are rounded, by up to half a millisecond in Matroska, so a request for exactly the start of a
 * frame must not give the frame before it.
 */
export const TIME_TOLERANCE = 0.0006;
/** Jumps up to this many seconds are decoded through without looking for a nearer key frame. */
const ALWAYS_SKIP = 1;
/** Seconds of decoding that a seek must save to be worth opening a new decoder. */
const MIN_SEEK_GAIN = 0.75;
/** Steps back of up to this many seconds count as going backwards, not as a jump. */
const STEP_BACK = 1;
/** Seconds decoded ahead. Hardware decoders were seen to pause for 0.3 s. */
const AHEAD_SECONDS = 0.4;
const MAX_AHEAD = 24;
/** Pictures kept for stepping back. */
const BEHIND = 8;
/** Pictures decoded in one go when moving backwards. */
const MAX_BLOCK = 64;
/** Decoders in hardware lend out only a few pictures. */
const HARDWARE_BEHIND = 2;
const HARDWARE_BLOCK = 6;
/** Pictures held for playing backwards. Small ones could be many more, but that would not save much decoding. */
const MOST_BACKWARDS = 96;

type Run = DecodeRun<VideoSample>;

interface HeldPicture {
  frame: DecodedFrame;
  /** Container time stamp of the picture, and up to when it is shown. */
  from: number;
  until: number;
}

/** Pictures from one place in one file. Calls must not overlap. All times are container time. */
export class VideoStream implements DecoderOwner {
  busy = false;
  reserved = false;
  lastUsed = 0;
  preferSoftware = false;

  private run: Run | null = null;
  /** When moving backwards: the stretch before the one in `run`, decoded while that one is being shown. */
  private earlier: Run | null = null;
  /** While the requests go backwards by themselves, as in a reversed clip. The other two are closed then. */
  private backward: BackwardRun<VideoSample> | null = null;
  /** What was handed out last. Independent of the runs, so it survives them. */
  private held: HeldPicture | null = null;
  /** Bytes of one picture, and seconds that it lasts; estimates until the first one is there. */
  private pictureBytes = 0;
  private pictureSeconds = 1 / 30;
  private hardware = false;
  private software: Promise<boolean> | null = null;
  private closed = false;

  constructor(private readonly media: OpenMedia & { video: NonNullable<OpenMedia['video']> }) {}

  /**
   * The picture shown at `time`; null if there is none or the stream was closed meanwhile. Once `hurry` is aborted, a
   * picture from close by is given instead of waiting for the right one.
   */
  async frameAt(time: number, hurry?: AbortSignal, pace?: Pace): Promise<DecodedFrame | null> {
    this.reserved = false;
    const t = time + TIME_TOLERANCE;
    const { held } = this;
    // A freeze frame asks for the same picture all the time, whatever there is around it.
    if (held && pace?.step === 0 && t >= held.from && t < held.until) return held.frame;
    if ((pace && pace.step < 0) || this.backward?.has(t)) return this.frameBackwards(t, pace ?? { step: 0, live: 0 }, hurry);
    this.closeBackward();
    const backwards = held !== null && t < held.from && held.from - t <= STEP_BACK;
    if (held && !this.run && t >= held.from && t < held.until) return held.frame;
    try {
      const run = await this.runFor(t, backwards);
      const sample = await run?.read(t, hurry);
      if (this.closed || !run || !sample) return null;
      const isRight = run.has(t);
      await this.hand(sample, t, isRight ? run.endOf(t) : sample.timestamp);
      if (this.closed) return null;
      if (!backwards) this.dropEarlier();
      else if (isRight) await this.lookBack(run, t);
      return this.held?.frame ?? null;
    } catch (error) {
      this.suspend();
      throw error;
    }
  }

  /** The picture at `time`, given to the decoder without anything that comes after it in the file. */
  async exactFrameAt(time: number): Promise<DecodedFrame | null> {
    this.suspend();
    const t = time + TIME_TOLERANCE;
    const sample = await this.sink().getSample(t);
    if (!sample) return null;
    try {
      if (this.closed) return null;
      await this.hand(sample, t, sample.timestamp);
      return this.held?.frame ?? null;
    } finally {
      sample.close();
    }
  }

  /** Gets a decoder ready to answer frameAt(time) quickly, without touching the picture that was handed out. */
  async prime(time: number, pace?: Pace): Promise<void> {
    this.reserved = true;
    const t = time + TIME_TOLERANCE;
    try {
      if (pace && pace.step < 0) {
        await (await this.startBackward()).prime(t, pace);
        return;
      }
      await (await this.runFor(t, false))?.read(t);
    } catch (error) {
      this.suspend();
      throw error;
    }
  }

  get backwards(): boolean {
    return this.backward !== null;
  }

  suspend(): void {
    this.run?.close();
    this.run = null;
    this.dropEarlier();
    this.closeBackward();
    releaseDecoder(this);
  }

  close(): void {
    this.closed = true;
    this.suspend();
    closeFrame(this.held?.frame);
    this.held = null;
  }

  private async frameBackwards(t: number, pace: Pace, hurry?: AbortSignal): Promise<DecodedFrame | null> {
    try {
      const run = await this.startBackward();
      const shown = await run.read(t, pace, hurry);
      if (this.closed || !shown) return null;
      await this.hand(shown.picture, t, shown.exact ? shown.until : shown.picture.timestamp);
      if (this.closed || !this.held) return null;
      this.held.frame.standIn = !shown.exact;
      return this.held.frame;
    } catch (error) {
      this.suspend();
      throw error;
    }
  }

  private async startBackward(): Promise<BackwardRun<VideoSample>> {
    if (this.backward) return this.backward;
    this.run?.close();
    this.run = null;
    this.dropEarlier();
    admitDecoder(this);
    // Decoders in software lend out as many pictures as there is memory for.
    const inSoftware = await (this.software ??= this.canUseSoftware());
    const { packets, track } = this.media.video;
    let bytes = 0;
    const sink = new VideoSampleSink(track, inSoftware ? { hardwareAcceleration: 'prefer-software' } : undefined);
    const backward = new BackwardRun<VideoSample>({
      open: (from, to) => sink.samples(from, to),
      keyBefore: async (t) => (await packets.getKeyPacket(t, { metadataOnly: true }))?.timestamp ?? null,
      room: () => {
        if (this.hardware && !inSoftware) return HARDWARE_BLOCK;
        return Math.max(4, Math.min(MOST_BACKWARDS, Math.floor(claimBackwards(this) / (bytes || this.pictureBytes || 1920 * 1080 * 1.5))));
      },
      seen: (sample) => {
        this.measure(sample);
        // Firefox makes pictures of four bytes a pixel in software as well.
        if (sample.format) bytes ||= sample.allocationSize();
      },
    }, this.pictureSeconds);
    if (this.closed) backward.close();
    else this.backward = backward;
    return backward;
  }

  private closeBackward(): void {
    this.backward?.close();
    this.backward = null;
  }

  private async canUseSoftware(): Promise<boolean> {
    try {
      const config = await this.media.video.track.getDecoderConfig();
      return config !== null && (await VideoDecoder.isConfigSupported({ ...config, hardwareAcceleration: 'prefer-software' })).supported === true;
    } catch {
      return false;
    }
  }

  /** The run that gives the picture at `t` soonest. */
  private async runFor(t: number, backwards: boolean): Promise<Run | null> {
    const { earlier } = this;
    if (this.run && (await this.isWithinReach(this.run, t))) {
      this.run.setLimits(this.limits(backwards));
    } else if (earlier && !earlier.failed && t >= earlier.earliest) {
      // Also when it has not come so far yet: a new decoder would have to start at the same key frame.
      this.earlier = null;
      this.run?.close();
      this.run = earlier;
    } else {
      // The old decoder goes first: two at a time would be slower.
      this.run?.close();
      this.run = null;
      this.dropEarlier();
      const run = await this.start(t, backwards);
      if (this.closed) {
        run.close();
        releaseDecoder(this);
      } else {
        this.run = run;
      }
    }
    return this.run;
  }

  private async isWithinReach(run: Run, t: number): Promise<boolean> {
    if (t < run.earliest) return false;
    if (run.has(t)) return true;
    if (run.failed) return false;
    if (t - run.reached <= ALWAYS_SKIP) return true;
    const key = await this.media.video.packets.getKeyPacket(t, { metadataOnly: true });
    return !key || key.timestamp - run.reached < MIN_SEEK_GAIN;
  }

  /** Decodes from the key frame before `t`. That is no slower than leaving out what comes before `t`. */
  private async start(t: number, backwards: boolean): Promise<Run> {
    const key = await this.media.video.packets.getKeyPacket(t, { metadataOnly: true });
    admitDecoder(this);
    const from = key?.timestamp ?? -Infinity;
    return new DecodeRun(this.sink().samples(from), from, this.limits(backwards));
  }

  /** Decodes the stretch before the one in hand, in time before that is used up. */
  private async lookBack(run: Run, t: number): Promise<void> {
    if (this.earlier || run.earliest === -Infinity || run.countBefore(t) > this.limits(true).behind / 2) return;
    const before = run.earliest - TIME_TOLERANCE;
    const key = await this.media.video.packets.getKeyPacket(before, { metadataOnly: true });
    if (!key || this.closed || this.run !== run) return;
    this.earlier = new DecodeRun(this.sink().samples(key.timestamp), key.timestamp, this.limits(true));
    // A failure is reported when the run is asked for a picture.
    this.earlier.read(before).catch(() => undefined);
  }

  private dropEarlier(): void {
    this.earlier?.close();
    this.earlier = null;
  }

  private limits(backwards: boolean): RunLimits {
    const room = Math.max(4, Math.floor(pictureAllowance() / (this.pictureBytes || 1920 * 1080 * 1.5)));
    if (backwards) return { behind: this.hardware ? HARDWARE_BLOCK : Math.min(MAX_BLOCK, room), ahead: 1 };
    const ahead = Math.min(MAX_AHEAD, Math.ceil(AHEAD_SECONDS / this.pictureSeconds), Math.ceil(room * 0.7));
    return { behind: Math.min(this.hardware ? HARDWARE_BEHIND : BEHIND, room - ahead), ahead };
  }

  private sink(): VideoSampleSink {
    return new VideoSampleSink(
      this.media.video.track, this.preferSoftware ? { hardwareAcceleration: 'prefer-software' } : undefined,
    );
  }

  private measure(sample: VideoSample): void {
    this.pictureBytes = sample.codedWidth * sample.codedHeight * 1.5;
    if (sample.duration > 0.001) this.pictureSeconds = sample.duration;
    // Decoders in software give three separate planes, those in hardware NV12 or something they keep to themselves.
    this.hardware = !sample.format?.startsWith('I4');
  }

  /** `until` is the time stamp of the sample itself if it is not the right one for `t`, only one from close by. */
  private async hand(sample: VideoSample, t: number, until: number): Promise<void> {
    const from = sample.timestamp > t ? -Infinity : sample.timestamp;
    const timestamp = sample.timestamp - this.media.origin;
    // After a seek within the same picture the consumer can keep its texture.
    if (this.held?.frame.timestamp === timestamp) {
      Object.assign(this.held, { from, until });
      this.held.frame.standIn = false;
      return;
    }
    this.measure(sample);
    const source = await drawable(sample);
    if (this.closed) {
      if (source !== sample) source.close();
      return;
    }
    const frame = toDecodedFrame(source, timestamp);
    if (source !== sample) source.close();
    closeFrame(this.held?.frame);
    this.held = { frame, from, until };
  }
}

function closeFrame(frame: DecodedFrame | undefined): void {
  const image = frame?.image;
  if (image && 'close' in image) image.close();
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
