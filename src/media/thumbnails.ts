import { type VideoSample, VideoSampleSink } from 'mediabunny';
import type { Id } from '../core/types';
import { isDecodingBusy } from './decoder-pool';
import { isDisposed } from './errors';
import { acquirePicture } from './images';
import { acquireMedia } from './open-media';
import { getEntry, notify, onFileChange } from './registry';
import { drawable } from './transparency';
import { TIME_TOLERANCE } from './video-stream';

const PARALLEL = 2;
/** Thumbnails of one file made in one pass. Small, so that newer requests do not wait long. */
const BATCH = 6;
/** Milliseconds that a batch waits at most for playback to end. Less often than that, one is made in between. */
const MAX_WAIT = 4000;
/** Times that a picture is tried, and milliseconds before the second one; it doubles after that. */
const MAX_ATTEMPTS = 3;
const RETRY_AFTER = 1500;
/** Older requests than this many are given up: the view has moved on, and asks again when it comes back. */
const MAX_QUEUED = 300;
const MAX_CACHE_BYTES = 96 * 1024 * 1024;
/** Requests are rounded to this many seconds. */
const TIME_STEP = 0.04;
const MAX_HEIGHT = 1080;

interface Job {
  key: string;
  assetId: Id;
  time: number;
  height: number;
  /** How often it went wrong. */
  failures: number;
  resolve(bitmap: ImageBitmap | null): void;
}

/** Oldest use first. */
const cache = new Map<string, ImageBitmap>();
let cacheBytes = 0;
const waiting = new Map<string, Promise<ImageBitmap | null>>();
/** Requests that failed again and again for this file; not tried any more until the file changes. */
const failed = new Set<string>();
const queue: Job[] = [];
let running = 0;

const prefixOf = (assetId: Id): string => `${assetId}|`;
const bytesOf = (bitmap: ImageBitmap): number => bitmap.width * bitmap.height * 4;

export function thumbnail(assetId: Id, sourceTime: number, height: number): Promise<ImageBitmap | null> {
  const entry = getEntry(assetId);
  if (!entry?.asset.video || !Number.isFinite(sourceTime) || !(height > 0)) return Promise.resolve(null);
  const still = entry.asset.kind === 'image';
  const step = still ? 0 : Math.round(Math.min(Math.max(0, sourceTime), entry.asset.duration) / TIME_STEP);
  const rows = Math.min(MAX_HEIGHT, Math.max(1, Math.round(height)));
  const key = `${prefixOf(assetId)}${step}|${rows}`;
  const cached = cache.get(key);
  if (cached) {
    cache.delete(key);
    cache.set(key, cached);
    return Promise.resolve(cached);
  }
  if (failed.has(key)) return Promise.resolve(null);
  const shared = waiting.get(key);
  if (shared) {
    // Asked for again: it counts as new.
    const index = queue.findIndex((job) => job.key === key);
    if (index >= 0) queue.push(...queue.splice(index, 1));
    return shared;
  }
  const promise = new Promise<ImageBitmap | null>((resolve) => {
    queue.push({ key, assetId, time: step * TIME_STEP, height: rows, failures: 0, resolve });
  });
  waiting.set(key, promise);
  while (queue.length > MAX_QUEUED) finish(queue.shift()!, null);
  // Later, so that all requests of one drawing pass are in the queue when the newest is chosen.
  queueMicrotask(pump);
  return promise;
}

function pump(): void {
  while (running < PARALLEL && queue.length > 0) {
    running++;
    void work().finally(() => {
      running--;
      pump();
    });
  }
}

/** Makes the newest thumbnail wanted and some others of the same file. */
async function work(): Promise<void> {
  for (let waited = 0; waited < MAX_WAIT && isDecodingBusy(); waited += 100) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const newest = queue.pop();
  if (!newest) return;
  const batch = [newest];
  // What went wrong before is tried alone: one damaged spot makes a whole batch fail.
  for (let i = queue.length - 1; i >= 0 && batch.length < BATCH && newest.failures === 0; i--) {
    const { assetId, failures } = queue[i]!;
    if (assetId === newest.assetId && failures === 0) batch.push(...queue.splice(i, 1));
  }
  const open = new Set(batch);
  const done = (job: Job, bitmap: ImageBitmap | null): void => {
    open.delete(job);
    finish(job, bitmap);
  };
  const retry = (job: Job): void => {
    open.delete(job);
    tryLater(job);
  };
  try {
    if (getEntry(newest.assetId)?.asset.kind === 'image') await makeStill(batch, done);
    else {
      // What playback came in between of goes back in the queue.
      for (const job of await makeFromVideo(batch, done, retry)) {
        open.delete(job);
        queue.unshift(job);
      }
    }
  } catch (error) {
    if (!isDisposed(error)) {
      console.warn('Thumbnails could not be made.', error);
      for (const job of open) retry(job);
    }
  } finally {
    for (const job of open) finish(job, null);
  }
}

/** The browser's graphics process restarts now and then, and nothing can be decoded or drawn until it is back. */
function tryLater(job: Job): void {
  if (++job.failures >= MAX_ATTEMPTS) {
    failed.add(job.key);
    finish(job, null);
    return;
  }
  setTimeout(() => {
    queue.unshift(job);
    pump();
  }, RETRY_AFTER * 2 ** (job.failures - 1));
}

type Done = (job: Job, bitmap: ImageBitmap | null) => void;

async function makeStill(batch: Job[], done: Done): Promise<void> {
  const lease = await acquirePicture(batch[0]!.assetId);
  if (!lease) return;
  try {
    const { bitmap, width, height } = lease.picture;
    for (const job of batch) {
      done(job, await createImageBitmap(bitmap, {
        premultiplyAlpha: 'premultiply',
        resizeWidth: Math.max(1, Math.round((width * job.height) / height)),
        resizeHeight: job.height,
        resizeQuality: 'medium',
      }));
    }
  } finally {
    lease.release();
  }
}

/** Returns the jobs it left alone because pictures are wanted elsewhere. */
async function makeFromVideo(batch: Job[], done: Done, retry: (job: Job) => void): Promise<Job[]> {
  const lease = await acquireMedia(batch[0]!.assetId);
  if (!lease) return [];
  try {
    const { video, origin } = lease.media;
    if (!video?.decodable) {
      for (const job of batch) failed.add(job.key);
      return [];
    }
    const first = await video.track.getFirstTimestamp();
    const jobs = [...batch].sort((a, b) => a.time - b.time);
    const times = jobs.map((job) => Math.max(first, job.time + origin) + TIME_TOLERANCE);
    // After a failure without the graphics card, whose pictures cannot be checked.
    const careful = batch[0]!.failures > 0;
    const sink = new VideoSampleSink(video.track, careful ? { hardwareAcceleration: 'prefer-software' } : undefined);
    let index = 0;
    for await (const sample of sink.samplesAtTimestamps(times)) {
      const job = jobs[index++]!;
      if (!sample) {
        failed.add(job.key);
        done(job, null);
        continue;
      }
      try {
        const { bitmap, isRight } = await shrink(sample, job.height);
        if (isRight ?? careful) done(job, bitmap);
        else retry(job);
      } finally {
        sample.close();
      }
      if (isDecodingBusy()) return jobs.slice(index);
    }
    return [];
  } finally {
    lease.release();
  }
}

/**
 * When the browser cannot draw it gives no error, but a black or empty picture. `isRight` is null for a black one that
 * cannot be checked.
 */
async function shrink(sample: VideoSample, height: number): Promise<{ bitmap: ImageBitmap; isRight: boolean | null }> {
  const width = Math.max(1, Math.round((sample.displayWidth * height) / sample.displayHeight));
  const canvas = new OffscreenCanvas(width, height);
  // Kept in main memory, where a restart of the graphics process does not reach it.
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('No canvas is available for thumbnails.');
  context.imageSmoothingQuality = 'medium';
  const source = await drawable(sample);
  source.draw(context, 0, 0, width, height);
  // The copy was made in main memory, so there it is certain.
  const isChecked = source !== sample;
  if (isChecked) source.close();
  const pixels = new Uint32Array(context.getImageData(0, 0, width, height).data.buffer);
  const isBlack = pixels.every((pixel) => (pixel & 0xffffff) === 0);
  return { isRight: isBlack && !isChecked ? await isReallyBlack(sample) : true, bitmap: canvas.transferToImageBitmap() };
}

/** Looks at the decoded picture itself. Null if it is not one that was decoded in main memory. */
async function isReallyBlack(sample: VideoSample): Promise<boolean | null> {
  const { format } = sample;
  // Firefox converts pictures to RGB as it decodes them.
  const isRgb = format === 'BGRX' || format === 'RGBX';
  if (!isRgb && !/^I4\d\dA?$/.test(format ?? '')) return null;
  const frame = sample.toVideoFrame();
  try {
    const data = new Uint8Array(frame.allocationSize());
    const [brightness] = await frame.copyTo(data);
    const { offset = 0, stride = 0 } = brightness ?? {};
    // Black is 16, or 0 in full range and in RGB, whose fourth byte means nothing. A few lines are enough.
    const step = stride * 8;
    for (let row = offset; row < offset + stride * frame.codedHeight; row += step) {
      const line = data.subarray(row, row + frame.codedWidth * (isRgb ? 4 : 1));
      if (line.some((value, i) => value > 24 && !(isRgb && i % 4 === 3))) return false;
    }
    return true;
  } catch {
    return false;
  } finally {
    frame.close();
  }
}

function finish(job: Job, bitmap: ImageBitmap | null): void {
  waiting.delete(job.key);
  if (bitmap && getEntry(job.assetId)) {
    cache.set(job.key, bitmap);
    cacheBytes += bytesOf(bitmap);
    // Callers may still hold what is dropped here, so it is left to the garbage collector instead of being closed.
    for (const [key, old] of cache) {
      if (cacheBytes <= MAX_CACHE_BYTES) break;
      cache.delete(key);
      cacheBytes -= bytesOf(old);
    }
    notify();
  }
  job.resolve(bitmap);
}

onFileChange((assetId) => {
  const prefix = prefixOf(assetId);
  for (const [key, bitmap] of cache) {
    if (!key.startsWith(prefix)) continue;
    cache.delete(key);
    cacheBytes -= bytesOf(bitmap);
  }
  for (const key of failed) if (key.startsWith(prefix)) failed.delete(key);
});
