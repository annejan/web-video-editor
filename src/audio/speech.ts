/** Finds the stretches of a sound in which somebody speaks. */

/** Seconds between two levels. */
export const LEVEL_HOP = 0.02;

/** Softer than this is never speech, in dB of full scale. */
const SILENCE = -55;
/** Between loud syllables and soft ones there is about this much, in dB. */
const RANGE = 26;
/** Speech is at least so much above the noise of the room, unless the noise is nearly as loud. */
const ABOVE_NOISE = 9;
const LEAST_RANGE = 12;
/** Fewer levels than this are a click or a bump. */
const SHORTEST = 4;
/** Fewer levels than this below the threshold do not end a word. */
const DIP = 5;
/** Added before and after, for soft consonants. */
const BEFORE = 0.06;
const AFTER = 0.14;

export interface Stretch {
  from: number;
  to: number;
}

function percentile(sorted: readonly number[], share: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]!;
}

/**
 * `levels` are RMS levels in dB, one every LEVEL_HOP seconds. Stretches with less than `pause` seconds between them become
 * one. The result is in seconds from the first level.
 */
export function findSpeech(levels: ArrayLike<number>, pause: number): Stretch[] {
  const sorted = Array.from(levels).sort((a, b) => a - b);
  const audible = sorted.filter((v) => v > SILENCE);
  if (audible.length === 0) return [];
  const loud = percentile(audible, 0.95);
  const threshold = Math.max(SILENCE, loud - RANGE, Math.min(percentile(sorted, 0.1) + ABOVE_NOISE, loud - LEAST_RANGE));
  const found: Stretch[] = [];
  let begin = -1;
  let end = 0;
  let above = 0;
  // Beyond the end, to close the last stretch.
  for (let i = 0; i <= levels.length + DIP; i++) {
    if (i < levels.length && levels[i]! > threshold) {
      if (begin < 0) begin = i;
      end = i + 1;
      above++;
    } else if (begin >= 0 && i - end >= DIP) {
      if (above >= SHORTEST) {
        const from = Math.max(0, begin * LEVEL_HOP - BEFORE);
        const to = Math.min(levels.length * LEVEL_HOP, end * LEVEL_HOP + AFTER);
        const last = found.at(-1);
        if (last && from - last.to < pause) last.to = to;
        else found.push({ from, to });
      }
      begin = -1;
      above = 0;
    }
  }
  return found;
}
