import type { DecodedFrame, FrameSource } from '../core/contracts';
import type { Id } from '../core/types';
import { noteFrameRequest } from './decoder-pool';
import { describeError, formatTime, isDisposed, isUnreadable } from './errors';
import { acquirePicture, type PictureLease } from './images';
import { reopen } from './locate';
import { acquireMedia, type MediaLease, type OpenMedia } from './open-media';
import { getEntry, setStatus } from './registry';
import { TIME_TOLERANCE, VideoStream } from './video-stream';

type Request = Parameters<FrameSource['get']>[0];

interface Job {
  time: number;
  assetId: Id;
  latestOnly: boolean;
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
    get({ assetId, streamKey, time, latestOnly = false }: Request) {
      if (disposed) return Promise.resolve(null);
      noteFrameRequest();
      return new Promise((resolve) => enqueue(streamKey, { assetId, time, latestOnly, resolve }));
    },
    prepare({ assetId, streamKey, time }) {
      if (!disposed) enqueue(streamKey, { assetId, time, latestOnly: true, resolve: null });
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
      const target = time + TIME_TOLERANCE;
      if (media.badRanges.some((range) => target >= range.from && target < range.to)) return null;

      stream.busy = true;
      try {
        if (job.resolve) return await stream.frameAt(time);
        await stream.prime(time);
        return null;
      } catch (error) {
        if (this.closed) return null;
        if (isDisposed(error)) {
          // The file was replaced or forgotten: openMedia() finds out which.
          this.releaseSource();
        } else if (isUnreadable(error)) {
          this.releaseSource();
          if (reopened || !(await reopen(job.assetId))) return null;
          reopened = true;
        } else if (++failures >= 3) {
          await markBad(job.assetId, media, time, error);
          return null;
        } else {
          // The first failure may date from long ago, such as a hardware decoder the browser took back from an idle
          // tab. A fresh decoder solves that; if it fails as well, the last attempt avoids the hardware.
          stream.preferSoftware = failures === 2;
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
  }
}

/**
 * Remembers that the pictures from here to the next key frame cannot be decoded, so that it is not tried again for
 * each of them. What comes before is still attempted, because the damage may start anywhere in the group.
 */
async function markBad(assetId: Id, media: OpenMedia, time: number, error: unknown): Promise<void> {
  const from = time + TIME_TOLERANCE;
  let to = Infinity;
  try {
    const packets = media.video?.packets;
    const key = await packets?.getKeyPacket(from, { metadataOnly: true });
    if (packets && key) to = (await packets.getNextKeyPacket(key, { metadataOnly: true }))?.timestamp ?? Infinity;
  } catch {
    // The rest of the picture counts as unusable then.
  }
  const known = media.badRanges.find((range) => range.to === to);
  if (known) known.from = Math.min(known.from, from);
  else media.badRanges.push({ from, to });
  const place = formatTime(time - media.origin);
  console.warn(`Decoding failed at ${place}.`, error);
  setStatus(assetId, 'error', `The picture could not be decoded around ${place}. ${describeError(error)}`);
}
