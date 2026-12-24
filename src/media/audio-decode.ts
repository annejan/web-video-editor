import { type AudioSample, AudioSampleSink, type InputAudioTrack } from 'mediabunny';
import { isDisposed, isUnreadable } from './errors';

/** Attempts to get past a damaged spot; each one skips twice as much sound, 12.7 s in all. */
const MAX_ATTEMPTS = 9;

/** Seconds of sound that may be lost for good where a damaged spot ends. */
const NEAR_ENOUGH = 0.05;

/**
 * The sound from as close after `failed` as it can be decoded, up to `resumed`. Skipping goes in steps that get longer,
 * so there can be seconds of good sound between the end of a damaged spot and the place where decoding went on.
 */
async function fillIn(sink: AudioSampleSink, failed: number, resumed: number, signal?: AbortSignal): Promise<AudioSample[]> {
  let found: AudioSample[] = [];
  let bad = failed;
  let good = resumed;
  while (good - bad > NEAR_ENOUGH && !signal?.aborted) {
    const middle = (bad + good) / 2;
    const part: AudioSample[] = [];
    try {
      for await (const sample of sink.samples(middle, good)) {
        // One that starts a rounding error before `good` is there already.
        if (sample.timestamp < good - sample.duration / 2) part.push(sample);
        else sample.close();
      }
    } catch (error) {
      for (const sample of part) sample.close();
      if (isDisposed(error) || isUnreadable(error)) break;
      bad = middle;
      continue;
    }
    if (part.length === 0) break;
    found = [...part, ...found];
    good = part[0]!.timestamp;
  }
  return found;
}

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
  let failedAt = start;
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
        const skipped = failures > 1;
        failures = 0;
        position = Math.max(position, sampleEnd);
        if (skipped) {
          const between = await fillIn(sink, failedAt, value.timestamp, signal);
          try {
            for (let sample = between.shift(); sample; sample = between.shift()) yield sample;
          } finally {
            for (const sample of between) sample.close();
          }
        }
        yield value;
      }
    } catch (error) {
      if (signal?.aborted) return;
      if (isDisposed(error) || isUnreadable(error) || ++failures >= MAX_ATTEMPTS) throw error;
      failedAt = position;
      if (failures > 1) position = Math.max(position, 0) + 0.05 * 2 ** (failures - 2);
    } finally {
      signal?.removeEventListener('abort', stop);
      stop();
    }
  }
}
