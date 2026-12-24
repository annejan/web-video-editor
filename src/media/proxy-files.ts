import type { Id } from '../core/types';

/**
 * Where proxies are kept: a folder of their own in the browser's file system, with for each one a video and a note about
 * it. The note is written when the video is complete, so a video without a note is one that was cut short.
 */
const FOLDER = 'proxies';
/** Held by whoever is making a proxy, in any tab. It lasts until the page that has it is closed. */
export const MAKING_LOCK = 'vidr-proxy-making';
/** Bytes read from the start, the middle and the end of a file to recognise it. */
const SAMPLE = 65_536;

/** What a file is recognised by. */
export interface FileMark {
  size: number;
  lastModified: number;
  digest: string;
}

export interface ProxyNote {
  /** Goes up when older proxies can no longer be used. */
  version: 1;
  /** Of the file in the same folder. Another one each time, so that a proxy that is in use is never written over. */
  name: string;
  bytes: number;
  /** The file that it was made from. */
  source: FileMark;
  /** Container time stamp of source time 0: the time stamps of a proxy are those of the original. */
  origin: number;
  /** Size of the original's picture, upright and with square pixels. */
  width: number;
  height: number;
}

export interface StoredProxy {
  file: File;
  note: ProxyNote;
}

const noteName = (assetId: Id): string => `${assetId}.json`;
export const newProxyName = (assetId: Id): string => `${assetId}.${crypto.randomUUID()}.mp4`;

/** Null where the browser does not let the page store files. */
export async function proxyFolder(create: boolean): Promise<FileSystemDirectoryHandle | null> {
  try {
    return await (await navigator.storage.getDirectory()).getDirectoryHandle(FOLDER, { create });
  } catch (error) {
    if (create && error instanceof Error && error.name === 'QuotaExceededError') throw error;
    return null;
  }
}

export async function markOf(file: File): Promise<FileMark> {
  const places = [0, Math.max(0, Math.floor((file.size - SAMPLE) / 2)), Math.max(0, file.size - SAMPLE)];
  const sample = await new Blob(places.map((at) => file.slice(at, at + SAMPLE))).arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', sample));
  return { size: file.size, lastModified: file.lastModified, digest: Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('') };
}

const sameMark = (a: FileMark, b: FileMark): boolean =>
  a.size === b.size && a.lastModified === b.lastModified && a.digest === b.digest;

/** The proxy that was made from this very file; null if there is none. That of another file is deleted. */
export async function readProxy(assetId: Id, original: File): Promise<StoredProxy | null> {
  const folder = await proxyFolder(false);
  const note = folder && await readNote(folder, noteName(assetId));
  if (!folder || !note) return null;
  // Most files that are not the right one are told by their size, without reading them.
  const isRight = note.source.size === original.size && sameMark(note.source, await markOf(original));
  const file = isRight ? await openVideo(folder, note) : null;
  if (!file) await deleteProxy(assetId);
  return file && { file, note };
}

/** Makes the proxy count, once its video is complete. */
export async function writeNote(assetId: Id, note: ProxyNote): Promise<void> {
  const folder = await proxyFolder(true);
  if (!folder) throw new Error('The folder for proxies is gone.');
  const handle = await folder.getFileHandle(noteName(assetId), { create: true });
  try {
    const writable = await handle.createWritable();
    await writable.write(JSON.stringify(note));
    await writable.close();
  } catch (error) {
    await folder.removeEntry(noteName(assetId)).catch(() => undefined);
    throw error;
  }
}

/** The note goes first: without it a video that stays behind is only wasted space. */
export async function deleteProxy(assetId: Id): Promise<void> {
  const folder = await proxyFolder(false);
  if (!folder) return;
  await folder.removeEntry(noteName(assetId)).catch(() => undefined);
  for (const name of await namesIn(folder)) if (name.startsWith(`${assetId}.`)) await removeVideo(folder, name);
}

export async function removeVideo(folder: FileSystemDirectoryHandle, name: string): Promise<void> {
  await folder.removeEntry(name).catch(() => undefined);
}

/** Deletes the proxies of assets that no project uses any more, and what a page left behind that closed while making one. */
export async function pruneProxies(keep: ReadonlySet<Id>): Promise<void> {
  const folder = await proxyFolder(false);
  if (!folder) return;
  const clean = async (): Promise<void> => {
    const wanted = new Set<string>();
    const names = await namesIn(folder);
    for (const name of names) {
      const assetId = name.slice(0, -'.json'.length);
      if (!name.endsWith('.json') || !keep.has(assetId)) continue;
      const note = await readNote(folder, name);
      if (note && (await openVideo(folder, note))) wanted.add(name).add(note.name);
    }
    for (const name of names) if (!wanted.has(name)) await removeVideo(folder, name);
  };
  if (!navigator.locks) return clean();
  // One that is being made has no note yet.
  await navigator.locks.request(MAKING_LOCK, { ifAvailable: true }, (lock) => (lock ? clean() : undefined));
}

async function namesIn(folder: FileSystemDirectoryHandle): Promise<string[]> {
  const names: string[] = [];
  for await (const name of folder.keys()) names.push(name);
  return names;
}

async function openVideo(folder: FileSystemDirectoryHandle, note: ProxyNote): Promise<File | null> {
  try {
    const file = await (await folder.getFileHandle(note.name)).getFile();
    return file.size === note.bytes ? file : null;
  } catch {
    return null;
  }
}

async function readNote(folder: FileSystemDirectoryHandle, name: string): Promise<ProxyNote | null> {
  try {
    const note: unknown = JSON.parse(await (await (await folder.getFileHandle(name)).getFile()).text());
    return isNote(note) ? note : null;
  } catch {
    // There is none, or the page was closed while it was being written.
    return null;
  }
}

function isNote(value: unknown): value is ProxyNote {
  if (typeof value !== 'object' || value === null) return false;
  const { version, name, bytes, source, origin, width, height } = value as Partial<ProxyNote>;
  const isSize = (n: unknown): boolean => typeof n === 'number' && Number.isFinite(n) && n > 0;
  return version === 1 && typeof name === 'string' && isSize(bytes) && isSize(width) && isSize(height)
    && Number.isFinite(origin) && typeof source === 'object' && source !== null
    && isSize(source.size) && Number.isFinite(source.lastModified) && typeof source.digest === 'string';
}
