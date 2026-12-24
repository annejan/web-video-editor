import type { Id } from '../core/types';
import { queryRead } from './file-access';
import { getEntry } from './registry';
import { openStoredCopy, readRecord, type StoredFile } from './storage';

/** What this browser has for an asset at this moment. */
export interface FoundFile {
  /** Can be read. */
  file: File | null;
  /** The browser wants the user's permission first. */
  waiting: boolean;
  /** The file on the disk is not the one that was imported any more. */
  changed: boolean;
  /** There is something for this asset, whether it can be read or not. */
  known: boolean;
  /** It is there after a reload too. */
  stored: boolean;
}

const matches = (a: { name: string; size: number; lastModified: number }, b: typeof a): boolean =>
  a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;

/**
 * Looks for the file behind an asset without changing anything. The browser's own copy goes before the file that the page
 * was given: that one may have been changed on the disk since, and not every browser notices.
 */
export async function findFile(assetId: Id): Promise<FoundFile> {
  const waitingFor = getEntry(assetId)?.pending;
  if (waitingFor) await waitingFor;
  const entry = getEntry(assetId);
  const record = await readRecord(assetId).catch(() => null);
  const found: FoundFile = {
    file: null, waiting: false, changed: false, known: record !== null || Boolean(entry?.file ?? entry?.handle), stored: record !== null,
  };
  // While another file is being copied the record is still about the one before it.
  const current = entry?.file && record?.kind === 'copy' && !matches(record, entry.file) ? null : record;
  const handle = current?.kind === 'handle' ? current.handle : entry?.handle;
  const candidates = [
    async () => (current?.kind === 'copy' ? openStoredCopy(current) : null),
    async () => {
      if (!handle) return null;
      found.waiting = (await queryRead(handle)) !== 'granted';
      return found.waiting ? null : handle.getFile();
    },
    async () => entry?.file ?? null,
  ];
  for (const candidate of candidates) {
    const file = await candidate().catch(() => null);
    if (file && await isReadable(file)) return { ...found, file, waiting: false, changed: hasChanged(current, file) };
  }
  return found;
}

const hasChanged = (record: StoredFile | null, file: File): boolean =>
  record?.kind === 'handle' && (record.size !== file.size || record.lastModified !== file.lastModified);

/** The first and the last byte: a file that was cut short is noticed too. */
async function isReadable(file: File): Promise<boolean> {
  if (file.size === 0) return false;
  try {
    const ends = await Promise.all([file.slice(0, 1).arrayBuffer(), file.slice(file.size - 1).arrayBuffer()]);
    return ends.every((end) => end.byteLength === 1);
  } catch {
    return false;
  }
}
