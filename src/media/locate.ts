import type { ImportItem } from '../core/contracts';
import type { Asset, Id } from '../core/types';
import { describeError, isAbortError } from './errors';
import { queryRead, requestRead } from './file-access';
import { checkFile } from './probe';
import {
  allEntries, attachFile, detachFile, ensureEntry, getEntry, removeEntry, setStatus, type MediaEntry,
} from './registry';
import { forgetStored, openStoredCopy, readRecord, rememberFile } from './storage';

const MISSING = 'The file could not be found. Choose it again to relink it.';
const NEEDS_PERMISSION = 'The browser needs your permission to open this file again.';

export async function restore(assets: Asset[]): Promise<void> {
  await Promise.all(assets.map((asset) => {
    const entry = ensureEntry(asset);
    if (entry.file) return undefined;
    if (!entry.pending) {
      setStatus(asset.id, 'loading', null);
      entry.pending = find(entry).finally(() => { entry.pending = null; });
    }
    return entry.pending;
  }));
}

async function find(entry: MediaEntry): Promise<void> {
  const { asset } = entry;
  try {
    const record = await readRecord(asset.id);
    if (record?.kind === 'handle') {
      entry.handle = record.handle;
      if ((await queryRead(record.handle)) === 'granted') await openHandle(entry);
      else setStatus(asset.id, 'needs-permission', NEEDS_PERMISSION);
      return;
    }
    const file = record ? await openStoredCopy(record) : null;
    if (getEntry(asset.id) !== entry) return;
    if (file) attachFile(asset, file, null);
    else setStatus(asset.id, 'missing', MISSING);
  } catch (error) {
    setStatus(asset.id, 'missing', describeError(error));
  }
}

async function openHandle(entry: MediaEntry): Promise<boolean> {
  const { asset, handle } = entry;
  if (!handle) return false;
  try {
    const file = await handle.getFile();
    if (getEntry(asset.id) !== entry) return false;
    attachFile(asset, file, handle);
    return true;
  } catch (error) {
    const denied = error instanceof Error && error.name === 'NotAllowedError';
    if (denied) detachFile(asset.id, 'needs-permission', NEEDS_PERMISSION);
    else detachFile(asset.id, 'missing', MISSING);
    return false;
  }
}

export async function requestPermissions(): Promise<void> {
  const waiting = [...allEntries()].filter((entry) => entry.status === 'needs-permission' && entry.handle);
  // All questions are asked at once, because the user gesture may have expired after the first answer.
  await Promise.all(waiting.map(async (entry) => {
    try {
      if (entry.handle && (await requestRead(entry.handle)) === 'granted') await openHandle(entry);
    } catch (error) {
      if (!isAbortError(error)) setStatus(entry.asset.id, 'needs-permission', NEEDS_PERMISSION);
    }
  }));
}

/**
 * Finds the file again after a read error: a File goes stale when the file on disk is changed. False if that failed;
 * the asset is then marked as missing.
 */
export async function reopen(assetId: Id): Promise<boolean> {
  const entry = getEntry(assetId);
  if (!entry) return false;
  if (entry.handle) return openHandle(entry);
  const record = await readRecord(assetId).catch(() => null);
  const copy = record?.kind === 'copy' ? await openStoredCopy(record) : null;
  if (getEntry(assetId) !== entry) return false;
  if (copy) attachFile(entry.asset, copy, null);
  else detachFile(assetId, 'missing', MISSING);
  return copy !== null;
}

export async function relink(assets: Asset[], items: ImportItem[]): Promise<Id[]> {
  const linked: Id[] = [];
  for (const asset of assets) {
    for (const item of candidatesFor(asset, items)) {
      if (!(await checkFile(asset, item.file))) continue;
      attachFile(asset, item.file, item.handle ?? null);
      keep(asset.id, item);
      linked.push(asset.id);
      break;
    }
  }
  return linked;
}

/** What the files are called that were unpacked from a bundle. There the names of some are changed. */
let unpacked: ReadonlyMap<Id, { path: string; size: number }> = new Map();
export const expectUnpacked = (files: typeof unpacked): void => { unpacked = files; };

/** Best match first: the name in a bundle, name and size, then name, then a renamed file (same size and modification time). */
function candidatesFor(asset: Asset, items: ImportItem[]): ImportItem[] {
  const inBundle = unpacked.get(asset.id);
  const score = ({ file }: ImportItem): number => {
    if (inBundle && file.size === inBundle.size && inBundle.path.normalize('NFC').endsWith(`/${file.name.normalize('NFC')}`)) return 4;
    if (file.name === asset.name) return file.size === asset.size ? 3 : 2;
    return file.size === asset.size && file.lastModified === asset.lastModified ? 1 : 0;
  };
  return items.filter((item) => score(item) > 0).sort((a, b) => score(b) - score(a));
}

/** Stores the file or its handle in the background; the asset is usable meanwhile. */
export function keep(assetId: Id, item: ImportItem): void {
  void rememberFile(assetId, item.file, item.handle ?? null).then((problem) => {
    const entry = getEntry(assetId);
    if (!problem || entry?.file !== item.file) return;
    setStatus(assetId, entry.status, entry.problem ? `${entry.problem} ${problem}` : problem);
  });
}

export async function forget(assetId: Id): Promise<void> {
  removeEntry(assetId);
  await forgetStored(assetId);
}
