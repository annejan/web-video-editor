import type { AudioReader } from '../core/contracts';
import type { Id } from '../core/types';
import { decodeAudio } from './audio-decode';
import { describeError, isDisposed, isUnreadable } from './errors';
import { reopen } from './locate';
import { acquireMedia, type MediaLease } from './open-media';
import { getEntry, setStatus } from './registry';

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
            const timestamp = sample.timestamp - origin;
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
            setStatus(assetId, 'error', `The sound could not be decoded completely. ${describeError(error)}`);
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
