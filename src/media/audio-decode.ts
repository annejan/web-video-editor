import { type AudioSample, AudioSampleSink, type InputAudioTrack } from 'mediabunny';
import { isDisposed, isUnreadable } from './errors';

/** Attempts to get past a damaged spot; each one skips twice as much sound, 12.7 s in all. */
const MAX_ATTEMPTS = 9;

/**
 * Decoded sound of [start, end) in container time, in order. The receiver closes the samples. A damaged spot is
 * retried once and then skipped; the error is thrown only if the sound does not resume. Ends early, without an
 * error, when `signal` is aborted.
 */
export async function* decodeAudio(
  track: InputAudioTrack, start: number, end: number, signal?: AbortSignal,
): AsyncGenerator<AudioSample, void, undefined> {
  const sink = new AudioSampleSink(track);
  let position = start;
  let failures = 0;
  while (!signal?.aborted && position < end) {
    const samples = sink.samples(position, end);
    // Also wakes up a next() that is waiting.
    const stop = (): void => void samples.return().catch(() => undefined);
    signal?.addEventListener('abort', stop, { once: true });
    try {
      for (;;) {
        const { done, value } = await samples.next();
        if (done) return;
        if (signal?.aborted) {
          value.close();
          return;
        }
        const sampleEnd = value.timestamp + value.duration;
        // Past the end the decoder still gives the last sample, and after a retry one that was delivered before.
        if (sampleEnd <= position) {
          value.close();
          continue;
        }
        failures = 0;
        position = Math.max(position, sampleEnd);
        yield value;
      }
    } catch (error) {
      if (signal?.aborted) return;
      if (isDisposed(error) || isUnreadable(error) || ++failures >= MAX_ATTEMPTS) throw error;
      if (failures > 1) position = Math.max(position, 0) + 0.05 * 2 ** (failures - 2);
    } finally {
      signal?.removeEventListener('abort', stop);
      stop();
    }
  }
}
