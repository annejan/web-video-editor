import type { DecodedFrame, FrameSource, Pace } from '../core/contracts';
import type { Id } from '../core/types';
import { noteFrameRequest } from './decoder-pool';
import { formatTime, isDisposed, isUnreadable } from './errors';
import { acquirePicture, type PictureLease } from './images';
import { reopen } from './locate';
import { acquireMedia, type MediaLease, type OpenMedia } from './open-media';
import { getEntry, reportDamage } from './registry';
import { TIME_TOLERANCE, VideoStream } from './video-stream';

/** Key frames tried after a damaged picture before the rest of the file is left for later. */
const MAX_DAMAGED_KEYS = 20;
/** Failed attempts at one picture before the last resort. */
const MAX_FAILURES = 3;
/** Seconds before a picture that only decodes on its own that are treated the same way when playing backwards. */
const FRAGILE_BEFORE = 0.4;
/** The start of a damaged stretch is looked for to within this many seconds: less than a picture lasts. */
const DAMAGE_PRECISION = 0.01;

type Request = Parameters<FrameSource['get']>[0];

interface Job {
  time: number;
  assetId: Id;
  latestOnly: boolean;
  hurry?: AbortSignal | undefined;
  pace?: Pace | undefined;
  /** Null for prepare(). */
  resolve: ((frame: DecodedFrame | null) => void) | null;
}

export function createFrameSource(): FrameSource {
  const streams = new Map<string, KeyedStream>();
  let disposed = false;

  const enqueue = (streamKey: string, job: Job): void => {
    let stream = streams.get(streamKey);
    if (!stream) streams.set(streamKey, (stream = new KeyedStream()));
    stream.push(job);
  };

  return {
    get({ assetId, streamKey, time, latestOnly = false, hurry, pace }: Request) {
      if (disposed) return Promise.resolve(null);
      noteFrameRequest();
      return new Promise((resolve) => enqueue(streamKey, { assetId, time, latestOnly, hurry, pace, resolve }));
    },
    prepare({ assetId, streamKey, time, pace }) {
      if (!disposed) enqueue(streamKey, { assetId, time, latestOnly: true, pace, resolve: null });
    },
    retain(streamKeys) {
      for (const [key, stream] of streams) {
        if (streamKeys.has(key)) continue;
        streams.delete(key);
        stream.close();
      }
    },
    dispose() {
      disposed = true;
      for (const stream of streams.values()) stream.close();
      streams.clear();
    },
  };
}

/** Answers the requests for one stream key in order. */
class KeyedStream {
  private readonly queue: Job[] = [];
  private running = false;
  private closed = false;
  private assetId: Id | null = null;
  private media: MediaLease | null = null;
  private video: VideoStream | null = null;
  /** Container time up to the next damage: pictures here only decode if the decoder does not see what comes after them. */
  private fragile: { from: number; to: number } | null = null;
  private picture: { lease: PictureLease; frame: DecodedFrame } | null = null;

  push(job: Job): void {
    this.queue.push(job);
    if (!this.running) void this.run();
  }

  close(): void {
    this.closed = true;
    this.releaseSource();
    for (const job of this.queue.splice(0)) job.resolve?.(null);
  }

  private async run(): Promise<void> {
    this.running = true;
    for (let job = this.queue.shift(); job; job = this.queue.shift()) {
      const overtaken = job.latestOnly && this.queue.some((later) => later.resolve !== null);
      let frame: DecodedFrame | null = null;
      if (!overtaken && !this.closed) {
        try {
          frame = await this.answer(job);
        } catch (error) {
          console.error(error);
        }
      }
      // close() may have run while the frame was on its way, and has then closed it.
      job.resolve?.(this.closed ? null : frame);
    }
    this.running = false;
  }

  private async answer(job: Job): Promise<DecodedFrame | null> {
    if (job.assetId !== this.assetId) {
      this.releaseSource();
      this.assetId = job.assetId;
    }
    const kind = getEntry(job.assetId)?.asset.kind;
    if (kind === undefined || kind === 'audio' || !Number.isFinite(job.time)) return null;
    return kind === 'image' ? this.showPicture(job.assetId) : this.decode(job);
  }

  private async showPicture(assetId: Id): Promise<DecodedFrame | null> {
    const lease = await acquirePicture(assetId);
    if (!lease || this.closed) {
      lease?.release();
      if (!lease) this.releaseSource();
      return null;
    }
    const { bitmap, width, height } = lease.picture;
    if (this.picture?.frame.image === bitmap) {
      lease.release();
      return this.picture.frame;
    }
    this.picture?.lease.release();
    this.picture = { lease, frame: { image: bitmap, width, height, rotation: 0, timestamp: 0 } };
    return this.picture.frame;
  }

  private async decode(job: Job): Promise<DecodedFrame | null> {
    let failures = 0;
    let reopened = false;
    while (!this.closed) {
      const media = await this.openMedia(job.assetId);
      const stream = this.video;
      if (!media || !stream) return null;
      const time = job.time + media.origin;
      const target = job.time + TIME_TOLERANCE;
      const within = (range: { from: number; to: number }): boolean => target >= range.from && target < range.to;
      if (getEntry(job.assetId)?.damage.some((d) => d.stream === 'picture' && within(d))) return null;
      const fragile = failures === MAX_FAILURES || (this.fragile !== null && within(this.fragile));

      stream.busy = true;
      try {
        if (!job.resolve) {
          if (!fragile) await stream.prime(time, job.pace);
          return null;
        }
        if (!fragile) return await stream.frameAt(time, job.hurry, job.pace);
        const frame = await stream.exactFrameAt(time);
        if (failures > 0) {
          this.fragile = { from: isBackwards(job) ? target - FRAGILE_BEFORE : target, to: await nextKeyFrame(media, target) };
        }
        return frame;
      } catch (error) {
        if (this.closed) return null;
        if (isDisposed(error)) {
          // The file was replaced or forgotten: openMedia() finds out which.
          this.releaseSource();
        } else if (isUnreadable(error)) {
          this.releaseSource();
          if (reopened || !(await reopen(job.assetId))) return null;
          reopened = true;
        } else if (fragile) {
          console.warn(`Decoding failed at ${formatTime(job.time)}.`, error);
          // It is not tried again for each picture up to the next key frame. What comes before is still attempted.
          const to = await nextReadable(media, stream, target);
          const from = isBackwards(job) ? await firstUnreadable(media, stream, target) : target;
          reportDamage(job.assetId, { stream: 'picture', from, to });
          return null;
        } else if (!job.resolve) {
          return null;
        } else {
          // The first failure may date from long ago, such as a hardware decoder the browser took back from an idle
          // tab. A fresh decoder solves that; if it fails as well, the next attempt avoids the hardware. The last one
          // stops at the picture itself, in case the damage comes after it.
          failures++;
          stream.preferSoftware = failures >= 2;
        }
      } finally {
        stream.busy = false;
        stream.lastUsed = performance.now();
      }
    }
    return null;
  }

  /** Makes sure `this.video` reads the current file. Null if there is nothing to decode. */
  private async openMedia(assetId: Id): Promise<OpenMedia | null> {
    if (this.media && !this.media.media.input.disposed) return this.media.media;
    this.releaseSource();
    const lease = await acquireMedia(assetId);
    if (!lease) return null;
    const { media } = lease;
    if (this.closed || !media.video?.decodable) {
      lease.release();
      return null;
    }
    this.media = lease;
    this.video = new VideoStream({ ...media, video: media.video });
    return media;
  }

  private releaseSource(): void {
    this.video?.close();
    this.video = null;
    this.media?.release();
    this.media = null;
    this.picture?.lease.release();
    this.picture = null;
    this.fragile = null;
  }
}

const isBackwards = (job: Job): boolean => job.pace !== undefined && job.pace.step < 0;

/**
 * Source time at which the damage around `target` starts. When playing backwards it is come upon at its end, and each
 * picture in it would be tried in turn.
 */
async function firstUnreadable(media: OpenMedia, stream: VideoStream, target: number): Promise<number> {
  const key = await media.video?.packets.getKeyPacket(target + media.origin, { metadataOnly: true }).catch(() => null);
  if (!key) return target;
  let good = key.timestamp - media.origin;
  let bad = target;
  let time = good;
  while (bad - good > DAMAGE_PRECISION) {
    try {
      await stream.exactFrameAt(time + media.origin);
      good = time;
    } catch {
      if (time === good) return good;
      bad = time;
    }
    time = (good + bad) / 2;
  }
  return bad;
}

/** Source time of the first key frame after `target` that can be decoded, so that one spot is reported in one piece. */
async function nextReadable(media: OpenMedia, stream: VideoStream, target: number): Promise<number> {
  let time = await nextKeyFrame(media, target);
  for (let i = 0; i < MAX_DAMAGED_KEYS && time !== Infinity; i++) {
    try {
      await stream.exactFrameAt(time + media.origin);
      break;
    } catch {
      time = await nextKeyFrame(media, time + TIME_TOLERANCE);
    }
  }
  return time;
}

/** Source time of the first key frame after `target`; Infinity if there is none or it cannot be found. */
async function nextKeyFrame(media: OpenMedia, target: number): Promise<number> {
  try {
    const packets = media.video?.packets;
    const key = await packets?.getKeyPacket(target + media.origin, { metadataOnly: true });
    const next = packets && key ? await packets.getNextKeyPacket(key, { metadataOnly: true }) : null;
    return next ? next.timestamp - media.origin : Infinity;
  } catch {
    return Infinity;
  }
}
