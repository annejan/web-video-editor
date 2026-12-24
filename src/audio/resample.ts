/**
 * Band-limited resampling with a windowed sinc.
 *
 * Every output sample depends only on its own position in the source, not on how the work was cut into
 * blocks. Blocks therefore join without a click, and preview and export give the same samples. An
 * AudioBufferSourceNode per block cannot do that: it interpolates without knowing its neighbour.
 */

/** Table entries per zero crossing; values in between are interpolated linearly. */
const PHASES = 512;
const ZERO_CROSSINGS = 24;
const MIN_ZERO_CROSSINGS = 4;
/** Above this step the kernel gets fewer zero crossings, so that extreme speeds stay affordable. */
const FULL_QUALITY_STEP = 6;
const KAISER_BETA = 9;
/** Keeps the transition band mostly below the Nyquist frequency. */
const CUTOFF = 0.96;

const tables = new Map<number, Float64Array>();

export function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; term > sum * 1e-12; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

function kernelTable(crossings: number): Float64Array {
  const cached = tables.get(crossings);
  if (cached) return cached;
  const length = crossings * PHASES;
  const table = new Float64Array(length + 2);
  const norm = besselI0(KAISER_BETA);
  for (let i = 0; i < length; i++) {
    const x = i / PHASES;
    const sinc = i === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    table[i] = sinc * besselI0(KAISER_BETA * Math.sqrt(1 - (i / length) ** 2)) / norm;
  }
  tables.set(crossings, table);
  return table;
}

function kernelShape(step: number): { crossings: number; scale: number; half: number } {
  const crossings = step <= FULL_QUALITY_STEP
    ? ZERO_CROSSINGS
    : Math.max(MIN_ZERO_CROSSINGS, Math.round(ZERO_CROSSINGS * FULL_QUALITY_STEP / step));
  const scale = CUTOFF / Math.max(1, step);
  return { crossings, scale, half: crossings / scale };
}

/** Source samples needed on both sides of a position. */
export function resampleMargin(step: number): number {
  return Math.ceil(kernelShape(step).half) + 1;
}

/**
 * Fills `out` with source values at `position`, `position + step`, … (in samples of `src`).
 * Samples outside `src` count as silence. A step of 1 from a whole position copies the samples unchanged.
 */
export function resample(src: Float32Array, position: number, step: number, out: Float32Array): void {
  if (step === 1 && Number.isInteger(position)) {
    const from = Math.max(0, -position);
    const to = Math.min(out.length, src.length - position);
    if (to > from) out.set(src.subarray(position + from, position + to), from);
    return;
  }
  const { crossings, scale, half } = kernelShape(step);
  const table = kernelTable(crossings);
  const tableScale = scale * PHASES;
  const last = src.length - 1;
  for (let n = 0; n < out.length; n++) {
    const at = position + n * step;
    const lo = Math.ceil(at - half);
    const hi = Math.floor(at + half);
    let sum = 0;
    let weights = 0;
    for (let i = lo; i <= hi; i++) {
      const x = Math.abs(i - at) * tableScale;
      const k = x | 0;
      const a = table[k]!;
      const w = a + (table[k + 1]! - a) * (x - k);
      weights += w;
      if (i >= 0 && i <= last) sum += src[i]! * w;
    }
    // Dividing by the weights removes the small ripple of the table at 0 Hz.
    out[n] = sum / weights;
  }
}
