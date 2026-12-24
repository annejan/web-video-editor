import type { AudioReader } from '../core/contracts';
import type { Id } from '../core/types';
import { decodeAudio } from './audio-decode';
import { isDisposed, isUnreadable } from './errors';
import { FrameGrid } from './frame-grid';
import { reopen } from './locate';
import type { MediaLease } from './media-pool';
import { acquireMedia } from './open-media';
import { getEntry, onFileChange, reportDamage } from './registry';

/** One for all readers of a file, because the parts of a split clip each have their own. */
const grids = new Map<Id, FrameGrid>();
onFileChange((assetId) => void grids.delete(assetId));

function gridOf(assetId: Id): FrameGrid {
  const grid = grids.get(assetId) ?? new FrameGrid();
  grids.set(assetId, grid);
  return grid;
}

export async function openAudio(assetId: Id): Promise<AudioReader | null> {
  if (getEntry(assetId)?.asset.kind === 'image') return null;
  const lease = await acquireMedia(assetId);
  if (!lease?.media.audio?.decodable) {
    lease?.release();
    return null;
  }
  return createReader(assetId, lease);
}

function createReader(assetId: Id, first: MediaLease): AudioReader {
  const held: { lease: MediaLease | null } = { lease: first };
  const closing = new AbortController();
  const swap = (next: MediaLease | null): void => {
    held.lease?.release();
    held.lease = next;
  };

  /** The open file; opened again if it was replaced since. */
  const current = async (): Promise<MediaLease | null> => {
    if (held.lease && !held.lease.media.input.disposed) return held.lease;
    swap(null);
    const fresh = await acquireMedia(assetId);
    if (closing.signal.aborted || !fresh?.media.audio?.decodable) {
      fresh?.release();
      return null;
    }
    // Another read() may have opened it in the meantime.
    swap(fresh);
    return fresh;
  };

  return {
    async *read(start, end, signal) {
      const stop = signal ? AbortSignal.any([signal, closing.signal]) : closing.signal;
      let position = start;
      for (let attempt = 0; attempt < 2 && !stop.aborted; attempt++) {
        const open = await current();
        const audio = open?.media.audio;
        if (!open || !audio) return;
        const { origin } = open.media;
        try {
          for await (const sample of decodeAudio(audio.track, position + origin, end + origin, stop)) {
            let buffer: AudioBuffer;
            try {
              buffer = sample.toAudioBuffer();
            } finally {
              sample.close();
            }
            let timestamp = sample.timestamp - origin;
            if (audio.onGrid) timestamp = gridOf(assetId).align(timestamp, buffer.length, buffer.sampleRate);
            position = Math.max(position, timestamp + buffer.duration);
            yield { buffer, timestamp };
          }
          return;
        } catch (error) {
          if (stop.aborted) return;
          if (isUnreadable(error)) {
            if (!(await reopen(assetId))) return;
          } else if (!isDisposed(error)) {
            console.warn('Decoding sound failed.', error);
            reportDamage(assetId, { stream: 'sound', from: position, to: Infinity });
            return;
          }
        }
      }
    },
    dispose() {
      closing.abort();
      swap(null);
    },
  };
}
