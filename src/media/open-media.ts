import type { Id } from '../core/types';
import { describeError, isUnreadable } from './errors';
import { reopen } from './locate';
import { type MediaLease, MediaPool } from './media-pool';
import { type OpenMedia, openFile } from './open-file';
import { fileOf, getEntry, onFileChange, reportDecodable, setStatus } from './registry';

const pool = new MediaPool(openAsset);

/** Shares one open input per asset. Null if the file is not available or not readable; the status then says why. */
export const acquireMedia = (assetId: Id): Promise<MediaLease | null> => pool.acquire(assetId);

async function openAsset(assetId: Id, goOn: () => void): Promise<OpenMedia | null> {
  for (let attempt = 0; ; attempt++) {
    const file = await fileOf(assetId);
    if (!file) return null;
    try {
      const media = await openFile(file);
      if (!media.video?.decodable && !media.audio?.decodable && getEntry(assetId)?.file === file) {
        // The project may come from a browser that could decode it.
        const { video, audio } = getEntry(assetId)?.asset ?? {};
        reportDecodable(assetId, video && { ...video, decodable: false }, audio && { ...audio, decodable: false });
      }
      return media;
    } catch (error) {
      if (attempt === 0 && isUnreadable(error) && (await reopen(assetId))) {
        goOn();
        continue;
      }
      if (getEntry(assetId)?.file === file) setStatus(assetId, 'error', describeError(error));
      return null;
    }
  }
}

onFileChange((assetId) => pool.drop(assetId));
