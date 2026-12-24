import type { Fft } from './fft';

const TAU = 2 * Math.PI;
/** A frequency that is this many times as strong as in the frame before is a new sound, and starts with its own phase. */
const NEW_SOUND = 4;
/** The same for sounds that an attack brings. */
const NEW_AT_ATTACK = 4;
/** A jump by this many periods, or a mismatch of this many radians, before turns are let go in full or not at all. */
const PERIODS = 2;
const MISMATCH = 2;
/** Radians that a nudge may move a frequency by, frame after frame, without a loss of level. */
const SMALL_STEP = 0.5;
/**
 * With squared Hann windows that overlap four times: the power of a sound whose frames have nothing in common, and
 * what neighbouring frames and those next to them add to it as far as they are alike.
 */
const POWER_ALONE = 1.094;
const POWER_NEXT = 1.062;
const POWER_SECOND = 0.094;
/** So much alike are pieces of noise by chance, because a few frequencies are compared at a time. */
const CHANCE = 0.2;
const POWER_WHOLE = POWER_ALONE + POWER_NEXT + POWER_SECOND;

/** The nearest phase to zero that means the same. */
const wrap = (phase: number): number => phase - TAU * Math.round(phase / TAU);

/** Two channels in one transform: the left one went in as the real part, the right one as the imaginary part. */
export interface Spectrum {
  re: Float64Array;
  im: Float64Array;
}

export const createSpectrum = (size: number): Spectrum => ({ re: new Float64Array(size), im: new Float64Array(size) });

/** Power of both channels together for each frequency. */
export function powerOf({ re, im }: Spectrum, out: Float64Array): Float64Array {
  const size = re.length;
  for (let b = 0; b < out.length; b++) {
    const mirror = (size - b) % size;
    out[b] = (re[b]! ** 2 + im[b]! ** 2 + re[mirror]! ** 2 + im[mirror]! ** 2) / 2;
  }
  return out;
}

/** How `a` is turned against `b` at some frequencies, both channels weighed by their strength: a complex number. */
function between(a: Spectrum, b: Spectrum, from: number, to: number): { re: number; im: number } {
  let re = 0;
  let im = 0;
  for (let bin = from; bin < to; bin++) {
    const mirror = (a.re.length - bin) % a.re.length;
    re += a.re[bin]! * b.re[bin]! + a.im[bin]! * b.im[bin]! + a.re[mirror]! * b.re[mirror]! + a.im[mirror]! * b.im[mirror]!;
    im += a.im[bin]! * b.re[bin]! - a.re[bin]! * b.im[bin]! + a.re[mirror]! * b.im[mirror]! - a.im[mirror]! * b.re[mirror]!;
  }
  return { re: re / 2, im: im / 2 };
}

function sum(values: Float64Array, from: number, to: number): number {
  let total = 0;
  for (let i = from; i < to; i++) total += values[i]!;
  return total;
}

/** One frame of a block, and by how much the phase of each of its frequencies is turned. */
export class Frame {
  /** Source sample in the middle of the window. */
  source = 0;
  /** How well the source around it goes on from the frame before, 1 at most. */
  likeness = 0;
  /** Samples of the way from the frame before that make up for time, and are not a jump. */
  nudge = 0;
  readonly spectrum: Spectrum;
  readonly power: Float64Array;
  /** Radians. The same for both channels, so what is between them stays as it was. */
  readonly turn: Float32Array;
  /** How alike the overlapping parts of this frame and the one before are, 0..1. */
  readonly match: Float32Array;
  /** The strongest frequency nearby, whose turn this one shares. */
  readonly peak: Int16Array;
  /** For peaks: the peak of the frame before that it goes on from; -1 for a new sound. */
  readonly parent: Int16Array;
  /** Taken off the turn again, see land(). */
  readonly relief: Float32Array;
  readonly relieved: Uint8Array;

  constructor(size: number) {
    const bins = size / 2 + 1;
    this.spectrum = createSpectrum(size);
    this.power = new Float64Array(bins);
    this.turn = new Float32Array(bins);
    this.match = new Float32Array(bins);
    this.peak = new Int16Array(bins);
    this.parent = new Int16Array(bins);
    this.relief = new Float32Array(bins);
    this.relieved = new Uint8Array(bins);
  }

  /** The source as it is. */
  startAfresh(): void {
    this.turn.fill(0);
    this.match.fill(1);
    this.parent.fill(-1);
    for (let b = 0; b < this.peak.length; b++) this.peak[b] = b;
  }

  /** The source goes on from the frame before without a jump: nothing changes. */
  goOnFrom(before: Frame): void {
    this.turn.set(before.turn);
    this.match.fill(1);
    this.peak.set(before.peak);
    this.parent.set(before.peak);
  }

  /**
   * The source jumps: turns each frequency so that it joins on to the frame before. `joint` is the spectrum one hop
   * before this frame in the source, where the frame before would have been without the jump. Frequencies around a
   * peak turn together with it, which keeps the shape of the wave. Up to `ease` radians of the turn are let go for
   * frequencies that the jump, `distance` samples, moved by whole periods. That keeps the pulses of a voice sharp,
   * because all its frequencies stay in step. For others it would put the sound out of tune. A nudge is left as it is
   * for low frequencies.
   */
  joinOnTo(before: Frame, joint: Spectrum, jointPower: Float64Array, distance: number, ease: number): void {
    const { power, turn, match, peak, parent } = this;
    const bins = power.length;
    const isPeak = (b: number) => power[b]! >= (power[b - 1] ?? 0) && power[b]! >= (power[b - 2] ?? 0)
      && power[b]! > (power[b + 1] ?? 0) && power[b]! > (power[b + 2] ?? 0);
    let from = 0;
    let at = 0;
    while (at < bins && !isPeak(at)) at++;
    // Silence has no peaks.
    if (at === bins) return this.startAfresh();
    while (from < bins) {
      let next = at + 1;
      while (next < bins && !isPeak(next)) next++;
      // The border is where it is most quiet between two peaks.
      let to = bins;
      if (next < bins) {
        to = at + 1;
        for (let b = at + 2; b <= next; b++) if (power[b]! < power[to]!) to = b;
      }
      const isNew = power[at]! > NEW_SOUND * before.power[at]!;
      const top = between(before.spectrum, joint, at, at + 1);
      const step = Math.atan2(top.im, top.re);
      const nudged = (TAU * at * this.nudge) / this.spectrum.re.length;
      const all = between(before.spectrum, joint, from, to);
      const strength = Math.sqrt(sum(before.power, from, to) * sum(jointPower, from, to)) + 1e-30;
      match.fill(isNew ? 1 : Math.max(0, all.re * Math.cos(step) + all.im * Math.sin(step)) / strength, from, to);
      const joined = Math.abs(nudged) < SMALL_STEP ? step + nudged : step;
      const exact = isNew ? 0 : wrap(before.turn[at]! + joined);
      const periods = (at / this.spectrum.re.length) * distance;
      const loose = ease * Math.min(1, Math.max(0, periods - 1) / PERIODS) * Math.max(0, 1 - Math.abs(joined) / MISMATCH);
      turn.fill(Math.sign(exact) * Math.max(0, Math.abs(exact) - loose), from, to);
      parent.fill(isNew ? -1 : before.peak[at]!, from, to);
      peak.fill(at, from, to);
      from = to;
      at = next;
    }
  }

  /** Where the power in `after` is far above that in `before`, an attack begins, and must keep its own phase. */
  letIn(after: Float64Array, before: Float64Array): void {
    const bins = after.length;
    for (let b = 0; b < bins; b++) {
      let louder = 0;
      for (let c = Math.max(0, b - 2); c <= Math.min(bins - 1, b + 2); c++) louder += after[c]! - NEW_AT_ATTACK * before[c]!;
      this.peak[b] = b;
      if (louder <= 0) continue;
      this.turn[b] = 0;
      this.match[b] = 1;
      this.parent[b] = -1;
    }
  }

  /**
   * Back to samples, with the turns applied. Changes the spectrum. Noise gets weaker where frames that are not alike
   * overlap; that is made up for.
   */
  synthesise(fft: Fft, next: Frame | undefined): Spectrum {
    const { spectrum, turn, relief, match } = this;
    const { re, im } = spectrum;
    const half = fft.size / 2;
    for (let b = 0; b <= half; b++) {
      const angle = turn[b]! - relief[b]!;
      const both = (match[b]! + (next?.match[b] ?? 1)) / 2;
      if (angle === 0 && both === 1) continue;
      const alike = Math.max(0, (both - CHANCE) / (1 - CHANCE));
      const level = Math.sqrt(POWER_WHOLE / (POWER_ALONE + alike * (POWER_NEXT + alike * POWER_SECOND)));
      const cos = level * Math.cos(angle);
      const sin = b === 0 || b === half ? 0 : level * Math.sin(angle);
      const r = re[b]!;
      const i = im[b]!;
      re[b] = r * cos - i * sin;
      im[b] = r * sin + i * cos;
      if (b === 0 || b === half) continue;
      const mirror = fft.size - b;
      const mr = re[mirror]!;
      const mi = im[mirror]!;
      re[mirror] = mr * cos + mi * sin;
      im[mirror] = mi * cos - mr * sin;
    }
    fft.inverse(re, im);
    return spectrum;
  }
}

/**
 * Makes the last frame come out with no turn at all, because the next block starts like that. What each sound has
 * been turned by in the end, half a period at most, is taken off little by little since that sound began: a change of
 * its frequency by a small fraction of a hertz. The first frame has no turn.
 */
export function land(frames: readonly Frame[]): void {
  const last = frames.length - 1;
  const end = frames[last]!;
  for (const frame of frames) {
    frame.relief.fill(0);
    frame.relieved.fill(0);
  }
  const roots = [...new Set(end.peak)].sort((a, b) => end.power[b]! - end.power[a]!);
  const path: number[] = [];
  for (const root of roots) {
    // Back to where the sound began, or to where it was part of a stronger one that is done already.
    path.length = 0;
    let index = last;
    let bin = root;
    while (index > 0 && bin >= 0 && !frames[index]!.relieved[bin]) {
      path.push(bin);
      bin = frames[index]!.parent[bin]!;
      index--;
    }
    const base = index > 0 && bin >= 0 ? frames[index]!.relief[bin]! : 0;
    const need = wrap(end.turn[root]! - base);
    path.forEach((b, i) => {
      const frame = frames[last - i]!;
      frame.relief[b] = base + need * (1 - i / path.length);
      frame.relieved[b] = 1;
    });
  }
  for (let index = 1; index <= last; index++) {
    const { peak, parent, relief, relieved } = frames[index]!;
    const before = frames[index - 1]!.relief;
    for (let b = 0; b < peak.length; b++) {
      if (peak[b] === b && !relieved[b] && parent[b]! >= 0) relief[b] = before[parent[b]!]!;
    }
    for (let b = 0; b < peak.length; b++) relief[b] = relief[peak[b]!]!;
  }
}
