import { type VideoSample, VideoSampleSink } from 'mediabunny';
import type { Id } from '../core/types';
import { isDecodingBusy } from './decoder-pool';
import { isDisposed } from './errors';
import { acquirePicture } from './images';
import { acquireMedia } from './open-media';
import { getEntry, notify, onFileChange } from './registry';
import { TIME_TOLERANCE } from './video-stream';

const PARALLEL = 2;
/** Thumbnails of one file made in one pass. Small, so that newer requests do not wait long. */
const BATCH = 6;
/** Milliseconds that a batch waits at most for playback to end. Less often than that, one is made in between. */
const MAX_WAIT = 4000;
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
  resolve(bitmap: ImageBitmap | null): void;
}

/** Oldest use first. */
const cache = new Map<string, ImageBitmap>();
let cacheBytes = 0;
const waiting = new Map<string, Promise<ImageBitmap | null>>();
/** Requests that failed for this file; not tried again until the file changes. */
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
    queue.push({ key, assetId, time: step * TIME_STEP, height: rows, resolve });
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
  for (let i = queue.length - 1; i >= 0 && batch.length < BATCH; i--) {
    if (queue[i]!.assetId === newest.assetId) batch.push(...queue.splice(i, 1));
  }
  const open = new Set(batch);
  const done = (job: Job, bitmap: ImageBitmap | null): void => {
    open.delete(job);
    finish(job, bitmap);
  };
  try {
    if (getEntry(newest.assetId)?.asset.kind === 'image') await makeStill(batch, done);
    else {
      // What playback came in between of goes back in the queue.
      for (const job of await makeFromVideo(batch, done)) {
        open.delete(job);
        queue.unshift(job);
      }
    }
  } catch (error) {
    if (!isDisposed(error)) {
      console.warn('Thumbnails could not be made.', error);
      for (const job of open) failed.add(job.key);
    }
  } finally {
    for (const job of open) finish(job, null);
  }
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
async function makeFromVideo(batch: Job[], done: Done): Promise<Job[]> {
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
    let index = 0;
    for await (const sample of new VideoSampleSink(video.track).samplesAtTimestamps(times)) {
      const job = jobs[index++]!;
      if (!sample) {
        failed.add(job.key);
        done(job, null);
        continue;
      }
      try {
        done(job, shrink(sample, job.height));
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

function shrink(sample: VideoSample, height: number): ImageBitmap {
  const width = Math.max(1, Math.round((sample.displayWidth * height) / sample.displayHeight));
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas is available for thumbnails.');
  context.imageSmoothingQuality = 'medium';
  sample.draw(context, 0, 0, width, height);
  return canvas.transferToImageBitmap();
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
