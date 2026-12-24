/** Test sounds, and ways to measure what became of them. */

export const RATE = 48000;

export const sine = (frequency: number, seconds: number, level = 0.5, rate = RATE): Float32Array<ArrayBuffer> =>
  Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => level * Math.sin((2 * Math.PI * frequency * i) / rate));

export function noise(seconds: number, level = 0.3): Float32Array<ArrayBuffer> {
  let seed = 5;
  return Float32Array.from({ length: Math.round(seconds * RATE) }, () => {
    seed = (seed * 48271) % 2147483647;
    return level * ((seed / 2147483647) * 2 - 1);
  });
}

/** Adds a short click at each of the times. */
export function addClicks(data: Float32Array, times: readonly number[]): void {
  for (const time of times) {
    const at = Math.round(time * RATE);
    for (let i = 0; i < 48; i++) data[at + i]! += 0.8 * (1 - i / 48) * (i % 2 ? -1 : 1);
  }
}

/** The pulses of a voice: a tone with all its harmonics in step up to 5 kHz. */
export function pulses(frequency: number, seconds: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let h = frequency; h < 5000; h += frequency) {
    for (let i = 0; i < out.length; i++) out[i]! += 0.02 * Math.cos((2 * Math.PI * h * i) / RATE);
  }
  return out;
}

/** A held low string: harmonics up to 5 kHz that get weaker, not in step. */
export function lowString(frequency: number, seconds: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let n = 1; n * frequency < 5000; n++) {
    for (let i = 0; i < out.length; i++) out[i]! += (0.2 / n) * Math.cos((2 * Math.PI * n * frequency * i) / RATE + n * n * 0.5);
  }
  return out;
}

/** How much of a sound is the same again `lag` samples later, 1 at most. */
export function repeats(data: Float32Array, lag: number): number {
  let same = 0;
  let all = 0;
  for (let i = lag; i < data.length; i++) {
    same += data[i]! * data[i - lag]!;
    all += data[i]! ** 2;
  }
  return same / all;
}

export const rms = (data: Float32Array): number => Math.sqrt(data.reduce((sum, v) => sum + v * v, 0) / data.length);
export const peak = (data: Float32Array): number => data.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
export const decibels = (ratio: number): number => 20 * Math.log10(ratio);

/** The frequency of a pure tone, from the times at which it crosses zero. */
export function pitch(data: Float32Array): number {
  let first = -1;
  let last = -1;
  let count = 0;
  for (let i = 1; i < data.length; i++) {
    const a = data[i - 1]!;
    const b = data[i]!;
    if (a >= 0 || b < 0) continue;
    last = i - b / (b - a);
    if (first < 0) first = last;
    else count++;
  }
  return (count * RATE) / (last - first);
}

/** Seconds at which something as steep as a click starts, at most one in 5 ms. */
export function clicks(data: Float32Array, steepness = 0.2): number[] {
  const found: number[] = [];
  let last = -Infinity;
  for (let i = 1; i < data.length; i++) {
    if (Math.abs(data[i]! - data[i - 1]!) < steepness) continue;
    if (i - last > 0.005 * RATE) found.push(i / RATE);
    last = i;
  }
  return found;
}

/** Fourth moment over squared second moment: how much of the sound is in sharp pulses. */
export function sharpness(data: Float32Array): number {
  const square = data.reduce((sum, v) => sum + v ** 2, 0) / data.length;
  return data.reduce((sum, v) => sum + v ** 4, 0) / data.length / square ** 2;
}

/** The largest second difference: a break in the wave of a low tone stands out in it. */
export function roughness(data: Float32Array): number {
  let worst = 0;
  for (let i = 2; i < data.length; i++) worst = Math.max(worst, Math.abs(data[i]! - 2 * data[i - 1]! + data[i - 2]!));
  return worst;
}
