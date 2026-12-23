import type { AssetStatus } from '../core/contracts';
import type { Asset, Id } from '../core/types';

/** What this session knows about one asset's file. */
export interface MediaEntry {
  asset: Asset;
  status: AssetStatus;
  problem: string | null;
  file: File | null;
  handle: FileSystemFileHandle | null;
  /** Set while the file is being looked for. */
  pending: Promise<void> | null;
}

const entries = new Map<Id, MediaEntry>();
const subscribers = new Set<() => void>();
const fileListeners = new Set<(assetId: Id) => void>();
let notifyQueued = false;

/** Tells the subscribers that something changed; calls in one task are combined. */
export function notify(): void {
  if (notifyQueued) return;
  notifyQueued = true;
  queueMicrotask(() => {
    notifyQueued = false;
    for (const fn of [...subscribers]) {
      try {
        fn();
      } catch (error) {
        console.error(error);
      }
    }
  });
}

export function subscribe(fn: () => void): () => void {
  // A wrapper, so that one function subscribed twice needs to be unsubscribed twice.
  const own = (): void => fn();
  subscribers.add(own);
  return () => void subscribers.delete(own);
}

/** `fn` runs when the file behind an asset is replaced or gone, so that caches made from it can be dropped. */
export function onFileChange(fn: (assetId: Id) => void): void {
  fileListeners.add(fn);
}

export const getEntry = (assetId: Id): MediaEntry | undefined => entries.get(assetId);

export const allEntries = (): Iterable<MediaEntry> => entries.values();

/** Adds an asset whose file is not known yet, or returns the existing entry. */
export function ensureEntry(asset: Asset): MediaEntry {
  let entry = entries.get(asset.id);
  if (!entry) {
    entry = { asset, status: 'loading', problem: null, file: null, handle: null, pending: null };
    entries.set(asset.id, entry);
  }
  entry.asset = asset;
  return entry;
}

export function attachFile(asset: Asset, file: File, handle: FileSystemFileHandle | null): MediaEntry {
  const entry = ensureEntry(asset);
  entry.file = file;
  entry.handle = handle;
  fireFileChange(asset.id);
  reportDecodable(asset.id, asset.video, asset.audio);
  return entry;
}

interface StreamState {
  codec?: string | null;
  decodable: boolean;
}

/** Sets the status of an available file from what this browser can decode of it. */
export function reportDecodable(assetId: Id, video?: StreamState | null, audio?: StreamState | null): void {
  const failing = [video && !video.decodable && 'picture', audio && !audio.decodable && 'sound'].filter(Boolean);
  if (failing.length === 0) return setStatus(assetId, 'ready', null);
  const codecs = [video, audio].flatMap((stream) => (stream && !stream.decodable && stream.codec ? [stream.codec] : []));
  const usable = video?.decodable || audio?.decodable;
  setStatus(
    assetId, usable ? 'ready' : 'error',
    `This browser cannot decode the ${failing.join(' and ')}${codecs.length > 0 ? ` (${codecs.join(', ')})` : ''}. `
      + 'Convert the file, for example to MP4 with H.264 and AAC.',
  );
}

export function setStatus(assetId: Id, status: AssetStatus, problem: string | null): void {
  const entry = entries.get(assetId);
  if (!entry || (entry.status === status && entry.problem === problem)) return;
  entry.status = status;
  entry.problem = problem;
  notify();
}

export function detachFile(assetId: Id, status: AssetStatus, problem: string | null): void {
  const entry = entries.get(assetId);
  if (!entry) return;
  entry.file = null;
  fireFileChange(assetId);
  setStatus(assetId, status, problem);
}

export function removeEntry(assetId: Id): void {
  if (!entries.delete(assetId)) return;
  fireFileChange(assetId);
  notify();
}

/** The file, after waiting for a search in progress. */
export async function fileOf(assetId: Id): Promise<File | null> {
  const entry = entries.get(assetId);
  if (entry?.pending) await entry.pending;
  return entries.get(assetId)?.file ?? null;
}

function fireFileChange(assetId: Id): void {
  for (const fn of fileListeners) fn(assetId);
}
