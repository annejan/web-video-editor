import type { Id } from '../core/types';
import { idbDelete, idbGet, idbGetAll, idbPut } from '../persist/db';
import { createFile } from './delivery-file';
import { describeError, formatBytes, isAbortError, isQuotaError, MediaError } from './errors';
import { sweepSpareRoom } from './spare-room';

const STORE = 'handles';
const FOLDER = 'media';
const ASKED_KEY = 'vidr.persist-asked';

interface RecordBase {
  assetId: Id;
  name: string;
  size: number;
  lastModified: number;
}

/**
 * Where to find an asset's file after a reload. A 'copy' record is written only once the copy in the origin-private
 * file system is complete, so a copy that was cut short is never taken for the file.
 */
export type StoredFile =
  | (RecordBase & { kind: 'handle'; handle: FileSystemFileHandle })
  | (RecordBase & { kind: 'copy'; type: string });

const copies = new Map<Id, AbortController>();
/**
 * Assets that got their files from this page. The clean-up leaves them alone: it reads all projects first, and a file that
 * comes in meanwhile, or that waits for the rest of an import, is in none of them.
 */
const arrived = new Set<Id>();
export const markArrived = (assetId: Id): void => void arrived.add(assetId);
/** For the assets of a project that was deleted. */
export const unmarkArrived = (assetIds: Iterable<Id>): void => { for (const id of assetIds) arrived.delete(id); };
let copyQueue: Promise<void> = Promise.resolve();

const describe = (assetId: Id, file: File): RecordBase =>
  ({ assetId, name: file.name, size: file.size, lastModified: file.lastModified });

export const readRecord = async (assetId: Id): Promise<StoredFile | null> =>
  ((await idbGet(STORE, assetId)) as StoredFile | undefined) ?? null;

/**
 * Makes sure the file can be found after a reload. With a handle that is a small record; without one the file is
 * copied. Resolves to a sentence for the user if that did not work, else null.
 */
export async function rememberFile(assetId: Id, file: File, handle: FileSystemFileHandle | null): Promise<string | null> {
  void askForPersistence();
  markArrived(assetId);
  copies.get(assetId)?.abort();
  if (handle) {
    try {
      const record: StoredFile = { ...describe(assetId, file), kind: 'handle', handle };
      await idbPut(STORE, assetId, record);
      void removeCopy(assetId);
      return null;
    } catch {
      // Not every browser can store a handle: fall through and make a copy.
    }
  }
  const controller = new AbortController();
  copies.set(assetId, controller);
  const job = copyQueue.then(() => copyFile(assetId, file, controller.signal));
  copyQueue = job.then(() => undefined, () => undefined);
  try {
    await job;
    return null;
  } catch (error) {
    if (controller.signal.aborted || isAbortError(error)) return null;
    const why = isQuotaError(error)
      ? `there is not enough browser storage free for ${formatBytes(file.size)}`
      : describeError(error).replace(/\.$/, '');
    return `No copy could be kept in this browser: ${why}. You will have to choose “${file.name}” again after a reload.`;
  } finally {
    if (copies.get(assetId) === controller) copies.delete(assetId);
  }
}

type MovableHandle = FileSystemFileHandle & { move?(folder: FileSystemDirectoryHandle, name: string): Promise<void> };

/**
 * Makes a file that is already in the browser's own file system the copy for an asset, without copying it. Null when
 * the browser cannot do that.
 */
export async function adoptFile(assetId: Id, file: File, stored: FileSystemFileHandle): Promise<File | null> {
  void askForPersistence();
  markArrived(assetId);
  const { move } = stored as MovableHandle;
  const folder = move ? await mediaFolder(true) : null;
  if (!move || !folder) return null;
  const record: StoredFile = { ...describe(assetId, file), kind: 'copy', type: file.type };
  // Until the record is there, a file in this folder counts as left over.
  await idbPut(STORE, assetId, record);
  try {
    await move.call(stored, folder, assetId);
    const adopted = await openStoredCopy(record);
    if (adopted) return adopted;
    throw new MediaError('The recording could not be read back.');
  } catch (error) {
    await idbDelete(STORE, assetId);
    throw error;
  }
}

export async function openStoredCopy(record: StoredFile & { kind: 'copy' }): Promise<File | null> {
  const folder = await mediaFolder(false);
  if (!folder) return null;
  try {
    const stored = await (await folder.getFileHandle(record.assetId)).getFile();
    if (stored.size !== record.size) return null;
    return new File([stored], record.name, { type: record.type, lastModified: record.lastModified });
  } catch {
    return null;
  }
}

export async function forgetStored(assetId: Id): Promise<void> {
  copies.get(assetId)?.abort();
  arrived.delete(assetId);
  // The record goes first: without it a leftover file is only wasted space.
  await idbDelete(STORE, assetId);
  await removeCopy(assetId);
}

export interface Unused {
  /** Whether a project uses the asset, or may do so soon. */
  isKept(assetId: Id): boolean;
  /** Asked before each file is deleted, because all this can take long. False ends it. */
  mayGoOn(): Promise<boolean>;
}

/** What nobody needs besides the assets in `keep`, which come from the stored projects. */
export const unusedBut = (keep: ReadonlySet<Id>, mayGoOn: Unused['mayGoOn']): Unused =>
  ({ isKept: (id) => keep.has(id) || arrived.has(id), mayGoOn });

/** Deletes records and copies of assets that no project uses any more, and copies that were cut short. */
export async function pruneStored({ isKept, mayGoOn }: Unused): Promise<void> {
  for (const { assetId } of (await idbGetAll(STORE)) as StoredFile[]) {
    if (isKept(assetId)) continue;
    if (!(await mayGoOn())) return;
    // It may have come back while that was asked.
    if (!isKept(assetId)) await forgetStored(assetId);
  }
  await sweepSpareRoom();
  const folder = await mediaFolder(false);
  if (!folder) return;
  const names: string[] = [];
  for await (const name of folder.keys()) names.push(name);
  for (const name of names) {
    // The record is written last, so a copy without one was cut short, unless this page is still making it.
    if (arrived.has(name) || (isKept(name) && (await readRecord(name)) !== null)) continue;
    if (!(await mayGoOn())) return;
    if (!arrived.has(name)) await removeCopy(name);
  }
}

/** Chrome gives every site this answer, whatever it really allows, so that none can learn about the disk. */
const SAME_FOR_ALL = 10 * 1024 ** 3;

/** Bytes that the browser still allows this site to store. Null when it does not tell. */
export async function freeStorage(): Promise<number | null> {
  const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
  if (estimate?.quota === undefined) return null;
  const free = Math.max(0, estimate.quota - (estimate.usage ?? 0));
  return free === SAME_FOR_ALL ? null : free;
}

/** Whether the browser allows this site to store so much more. That the disk has room for it is not certain then. */
export async function hasRoom(bytes: number): Promise<boolean> {
  const free = await freeStorage();
  if (free !== null) return bytes <= free;
  if (bytes <= SAME_FOR_ALL) return true;
  // Asking for an empty file of that size takes no time or space, and is refused when there would be too much.
  const name = crypto.randomUUID();
  const folder = await mediaFolder(true);
  try {
    const file = folder && await createFile(folder, name);
    try {
      await file?.resize(bytes);
      await file?.resize(0);
    } finally {
      await file?.close();
    }
    return true;
  } catch (error) {
    return !isQuotaError(error);
  } finally {
    await removeCopy(name);
  }
}

async function copyFile(assetId: Id, file: File, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (!(await hasRoom(file.size))) {
    throw new DOMException('Not enough storage.', 'QuotaExceededError');
  }
  const folder = await mediaFolder(true);
  if (!folder) throw new MediaError('this browser, or this private window, does not let the page store files');
  try {
    const target = await createFile(folder, assetId);
    try {
      await file.stream().pipeTo(new WritableStream({ write: (piece: Uint8Array<ArrayBuffer>) => target.write(piece) }), { signal });
    } catch (error) {
      await target.close().catch(() => {});
      throw error;
    }
    await target.close();
    const written = (await (await folder.getFileHandle(assetId)).getFile()).size;
    if (written !== file.size) throw new MediaError('the copy is incomplete');
    signal.throwIfAborted();
    const record: StoredFile = { ...describe(assetId, file), kind: 'copy', type: file.type };
    await idbPut(STORE, assetId, record);
    // forgetStored() may have run while the record was being written.
    if (signal.aborted) await idbDelete(STORE, assetId);
    signal.throwIfAborted();
  } catch (error) {
    await removeCopy(assetId);
    throw error;
  }
}

export async function removeCopy(assetId: Id): Promise<void> {
  try {
    await (await mediaFolder(false))?.removeEntry(assetId);
  } catch {
    // There was no copy.
  }
}

export async function mediaFolder(create: boolean): Promise<FileSystemDirectoryHandle | null> {
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(FOLDER, { create });
  } catch (error) {
    if (create && isQuotaError(error)) throw error;
    return null;
  }
}

/** Asks once, ever: Firefox shows the user a question for it. */
export async function askForPersistence(): Promise<void> {
  try {
    if (localStorage.getItem(ASKED_KEY)) return;
    localStorage.setItem(ASKED_KEY, '1');
    if (!(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    // Storage is only less certain without it.
  }
}
