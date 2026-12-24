import type { Asset } from '../core/types';
import { describeError, isUnreadable } from './errors';
import { reopen } from './locate';
import { probe } from './probe';
import { attachFile, ensureEntry, setStatus } from './registry';
import { adoptFile, rememberFile } from './storage';

export async function addRecording(
  file: File, stored: FileSystemFileHandle | null, enter: (asset: Asset) => Promise<boolean>,
): Promise<Asset> {
  const asset: Asset = { ...await probe(file), recorded: true };
  const entry = ensureEntry(asset);
  const work = settle(asset, file, stored, enter);
  // The project has the asset before it has a file: whoever asks for that waits.
  entry.pending = work.catch(() => {}).finally(() => { entry.pending = null; });
  await work;
  return asset;
}

async function settle(asset: Asset, file: File, stored: FileSystemFileHandle | null, enter: (asset: Asset) => Promise<boolean>): Promise<void> {
  if (!await enter(asset)) {
    attachFile(asset, file, null);
    setStatus(asset.id, 'ready', 'The project could not be stored in this browser, and this recording neither. Save it to a file before you close the window.');
    return;
  }
  if (stored) {
    try {
      const own = await adoptFile(asset.id, file, stored);
      if (own) {
        attachFile(asset, own, null);
        return;
      }
    } catch (error) {
      // Moved but not to be read: there is nothing left to copy.
      if (isUnreadable(error)) {
        setStatus(asset.id, 'missing', describeError(error));
        throw error;
      }
      console.warn('The recording could not be moved, so it is copied.', error);
    }
  }
  await keepRecording(asset, file);
}

export async function keepRecording(asset: Asset, file: File): Promise<void> {
  attachFile(asset, file, null);
  // Waits for it: the file that is copied goes away when this is done.
  const problem = await rememberFile(asset.id, file, null).catch(describeError);
  if (problem) setStatus(asset.id, 'ready', 'There was no room to keep this recording in the browser. Save it to a file before you close the window.');
  else await reopen(asset.id);
}
