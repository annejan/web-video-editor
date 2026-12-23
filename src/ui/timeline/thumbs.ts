import { media } from '../../media';
import type { Id } from '../../core/types';

/** Pictures for the clips on the timeline: asks for few, and drops requests that scrolling or zooming has made useless. */

const MAX_KEPT = 700;
const MAX_ASKED = 6;
/** Wait until the view has stopped moving. */
const SETTLE_MS = 70;
const RETRY_MS = 10_000;

interface Entry {
  bitmap: ImageBitmap | null;
  at: number;
}

interface Request {
  assetId: Id;
  time: number;
  height: number;
  wanted: Set<Painter>;
}

/** Something that draws thumbnails and wants to draw again when more have come. */
export interface Painter {
  repaint(): void;
}

const kept = new Map<string, Entry>();
const queue = new Map<string, Request>();
const dirty = new Set<Painter>();
let asked = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let raf = 0;

const keyOf = (assetId: Id, time: number, height: number) => `${assetId}|${time.toFixed(4)}|${height}`;

function lookUp(key: string): ImageBitmap | null {
  const entry = kept.get(key);
  // The media module may have closed it to save memory; a closed bitmap has no width.
  return entry?.bitmap && entry.bitmap.width > 0 ? entry.bitmap : null;
}

/**
 * The picture at a multiple of `step` seconds, or for the time being one from close by. Asks for it when it is
 * not there; the painter is then called again.
 */
export function thumbnailFor(painter: Painter, assetId: Id, time: number, step: number, height: number): ImageBitmap | null {
  const key = keyOf(assetId, time, height);
  const found = lookUp(key);
  if (found) {
    const entry = kept.get(key)!;
    kept.delete(key);
    kept.set(key, entry);
    return found;
  }
  const failed = kept.get(key);
  const mayAsk = !failed || failed.bitmap !== null || performance.now() - failed.at > RETRY_MS;
  if (mayAsk && media.status(assetId) === 'ready') ask(painter, key, { assetId, time, height });
  if (step > 0) {
    for (let coarse = step * 2, i = 0; i < 6; i++, coarse *= 2) {
      const near = lookUp(keyOf(assetId, Math.floor(time / coarse) * coarse, height));
      if (near) return near;
    }
    const finer = lookUp(keyOf(assetId, time + step / 2, height));
    if (finer) return finer;
  }
  return null;
}

function ask(painter: Painter, key: string, request: Omit<Request, 'wanted'>): void {
  const waiting = queue.get(key);
  if (waiting) waiting.wanted.add(painter);
  else queue.set(key, { ...request, wanted: new Set([painter]) });
  clearTimeout(timer);
  timer = setTimeout(pump, SETTLE_MS);
}

/** The painters are about to draw something else, or are gone. */
export function forgetRequests(painters: ReadonlySet<Painter>): void {
  for (const [key, request] of queue) {
    for (const painter of request.wanted) if (painters.has(painter)) request.wanted.delete(painter);
    if (request.wanted.size === 0) queue.delete(key);
  }
}

function pump(): void {
  while (asked < MAX_ASKED && queue.size > 0) {
    const [key, request] = queue.entries().next().value!;
    queue.delete(key);
    asked++;
    media.thumbnail(request.assetId, request.time, request.height)
      .catch(() => null)
      .then((bitmap) => {
        asked--;
        kept.set(key, { bitmap, at: performance.now() });
        while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
        if (bitmap) for (const painter of request.wanted) repaintSoon(painter);
        pump();
      });
  }
}

export function repaintSoon(painter: Painter): void {
  dirty.add(painter);
  raf ||= requestAnimationFrame(() => {
    raf = 0;
    const list = [...dirty];
    dirty.clear();
    for (const p of list) p.repaint();
  });
}

export function cancelRepaint(painter: Painter): void {
  dirty.delete(painter);
}

/* Painters whose file is still being analysed or is not available yet. */
const unfinished = new Set<Painter>();
let watching: (() => void) | null = null;
let mediaTimer: ReturnType<typeof setTimeout> | undefined;

export function setUnfinished(painter: Painter, waiting: boolean): void {
  if (waiting) unfinished.add(painter);
  else unfinished.delete(painter);
  if (unfinished.size > 0) {
    watching ??= media.subscribe(() => {
      mediaTimer ??= setTimeout(() => {
        mediaTimer = undefined;
        for (const p of unfinished) repaintSoon(p);
      }, 200);
    });
  } else {
    watching?.();
    watching = null;
  }
}
