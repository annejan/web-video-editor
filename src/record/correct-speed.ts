import { resample, resampleMargin } from '../audio/resample';

const PIECE = 1 << 17;

/**
 * Gives the sound another length without a change that can be heard: each second becomes 1 + drift seconds. In pieces,
 * because a recording can be larger than the memory. `read` gives samples [from, to), which always exist. Returns
 * the new number of samples.
 */
export function correctSpeed(
  length: number, drift: number, read: (from: number, to: number) => Float32Array, write: (samples: Float32Array<ArrayBuffer>) => void,
): number {
  const step = 1 / (1 + drift);
  const margin = resampleMargin(step);
  const total = Math.round(length * (1 + drift));
  for (let from = 0; from < total; from += PIECE) {
    const out = new Float32Array(Math.min(PIECE, total - from));
    const first = Math.max(0, Math.floor(from * step) - margin);
    const last = Math.min(length, Math.ceil((from + out.length) * step) + margin);
    resample(read(first, last), from * step - first, step, out);
    write(out);
  }
  return total;
}
