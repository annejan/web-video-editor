import type { Waveform } from '../../core/contracts';

const FACTOR = 16;

/** Coarser versions of finished waveforms, so that an hour of sound in a few pixels is not read peak by peak. */
const pyramids = new WeakMap<Float32Array, Float32Array[]>();

function pyramid(peaks: Float32Array): Float32Array[] {
  let levels = pyramids.get(peaks);
  if (!levels) {
    levels = [peaks];
    let last = peaks;
    while (last.length > 4096) {
      const next = new Float32Array(Math.ceil(last.length / FACTOR));
      for (let i = 0; i < last.length; i++) {
        const j = (i / FACTOR) | 0;
        if (last[i]! > next[j]!) next[j] = last[i]!;
      }
      levels.push(next);
      last = next;
    }
    pyramids.set(peaks, levels);
  }
  return levels;
}

/** Loudest peak between two source times. */
export function peakReader(wave: Waveform): (from: number, to: number) => number {
  const levels = wave.done ? pyramid(wave.peaks) : [wave.peaks];
  const filled = wave.done ? wave.peaks.length : wave.filled;
  return (from, to) => {
    let lo = from * wave.rate;
    let hi = to * wave.rate;
    let level = 0;
    while (level < levels.length - 1 && hi - lo > FACTOR * 4) {
      lo /= FACTOR;
      hi /= FACTOR;
      level++;
    }
    const data = levels[level]!;
    const first = Math.max(0, Math.floor(lo));
    const last = Math.min(level === 0 ? filled : data.length, Math.max(first + 1, Math.ceil(hi)));
    let peak = 0;
    for (let i = first; i < last; i++) if (data[i]! > peak) peak = data[i]!;
    return peak;
  };
}
