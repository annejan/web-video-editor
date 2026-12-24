import type { ProxyFacts } from '../core/contracts';
import type { Id } from '../core/types';
import { type MediaLease, MediaPool } from './media-pool';
import { type OpenMedia, openFile } from './open-file';
import { deleteProxy, readProxy, type StoredProxy } from './proxy-files';
import { getEntry, notify, onFileChange } from './registry';

/** The proxies of the assets of this session, found by the files that they were made from. */
const known = new Map<Id, StoredProxy>();
const pool = new MediaPool(openProxy);
/** The general switch. */
let wanted = true;

/** Tells other tabs that the proxy of an asset is new or gone: they may have the same file open. */
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('vidr-proxies');
if (channel) channel.onmessage = ({ data }: MessageEvent<unknown>) => { if (typeof data === 'string') void lookForProxy(data); };

export function proxyFacts(assetId: Id): ProxyFacts | null {
  const note = known.get(assetId)?.note;
  return note ? { bytes: note.bytes } : null;
}

/** Whether previews take the pictures of this asset from its proxy. */
export const usesProxy = (assetId: Id): boolean => wanted && known.has(assetId);

export function useProxies(on: boolean): void {
  if (wanted === on) return;
  wanted = on;
  notify();
}

/** Null if there is none that can be read. */
export const acquireProxy = (assetId: Id): Promise<MediaLease | null> => pool.acquire(assetId);

async function openProxy(assetId: Id): Promise<OpenMedia | null> {
  const proxy = known.get(assetId);
  if (!proxy) return null;
  try {
    const { origin, width, height } = proxy.note;
    const media = await openFile(proxy.file);
    if (media.video?.decodable) return { ...media, origin, standsFor: { width, height } };
    media.input.dispose();
    throw new Error('This browser cannot decode it.');
  } catch (error) {
    // It is not tried for every picture. Another tab may have deleted it.
    if (known.get(assetId) === proxy) {
      console.warn('A proxy could not be opened.', error);
      set(assetId, null);
    }
    return null;
  }
}

/** Finds out again whether there is a proxy for the file that the asset has now. */
export async function lookForProxy(assetId: Id): Promise<boolean> {
  const entry = getEntry(assetId);
  const file = entry?.asset.kind === 'video' ? entry.file : null;
  const found = file && await readProxy(assetId, file).catch(() => null);
  if (getEntry(assetId)?.file !== file) return known.has(assetId);
  set(assetId, found);
  return found !== null;
}

function set(assetId: Id, proxy: StoredProxy | null): void {
  const before = known.get(assetId);
  if (before?.note.name === proxy?.note.name) return;
  if (proxy) known.set(assetId, proxy);
  else known.delete(assetId);
  pool.drop(assetId);
  notify();
}

/** Uses a proxy that was just made. False if the asset has got another file, or none, meanwhile. */
export async function takeProxy(assetId: Id): Promise<boolean> {
  if (!(await lookForProxy(assetId))) return false;
  channel?.postMessage(assetId);
  return true;
}

export async function removeProxy(assetId: Id): Promise<void> {
  set(assetId, null);
  await deleteProxy(assetId);
  channel?.postMessage(assetId);
}

onFileChange((assetId) => {
  const { file } = getEntry(assetId) ?? {};
  // Not a moment longer: it may be the proxy of another file. That of the same file comes back when it is recognised.
  set(assetId, null);
  if (file) void lookForProxy(assetId);
});
