import type { Id } from '../core/types';
import { getEntry } from './registry';

/** Which of these assets is the file behind `handle`; null if none is. */
export async function assetOfFile(assetIds: Iterable<Id>, handle: FileSystemFileHandle): Promise<Id | null> {
  const file = await handle.getFile().catch(() => null);
  for (const id of assetIds) {
    const entry = getEntry(id);
    if (!entry) continue;
    if (entry.handle) {
      if (await entry.handle.isSameEntry(handle).catch(() => false)) return id;
    } else if (file && file.size > 0) {
      // Imported without a handle: all that is left to compare is what the file looks like from outside.
      const { name, size, lastModified } = entry.asset;
      if (file.name === name && file.size === size && file.lastModified === lastModified) return id;
    }
  }
  return null;
}
