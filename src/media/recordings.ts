import type { Asset } from '../core/types';
import { describeError, isUnreadable } from './errors';
import { reopen } from './locate';
import { probe } from './probe';
import { attachFile, setStatus } from './registry';
import { adoptFile, rememberFile } from './storage';

export async function addRecording(file: File, stored: FileSystemFileHandle | null): Promise<Asset> {
  const asset: Asset = { ...await probe(file), recorded: true };
  if (stored) {
    try {
      const own = await adoptFile(asset.id, file, stored);
      if (own) {
        attachFile(asset, own, null);
        return asset;
      }
    } catch (error) {
      // Moved but not to be read: there is nothing left to copy.
      if (isUnreadable(error)) throw error;
      console.warn('The recording could not be moved, so it is copied.', error);
    }
  }
  attachFile(asset, file, null);
  // Waits for it: the file that is copied goes away when this is done.
  const problem = await rememberFile(asset.id, file, null).catch(describeError);
  if (problem) setStatus(asset.id, 'ready', 'There was no room to keep this recording in the browser. Save it to a file before you close the window.');
  else await reopen(asset.id);
  return asset;
}
