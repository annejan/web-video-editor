/** Loudness and true peak after ITU-R BS.1770-4, with the gates of EBU R 128. */
import type { MixLoudness } from '../core/contracts';
import { besselI0 } from './resample';

/** The loudness is −Infinity when there is no sound, or none above the absolute gate. */
export type Loudness = MixLoudness;

/** LUFS below which a block does not count at all. */
const ABSOLUTE_GATE = -70;
/** Blocks that are this many LU below the average of the others do not count either. */
const RELATIVE_GATE = -10;
/** Seconds of a block, and between the starts of two blocks. */
const HOP = 0.1;
const HOPS_PER_BLOCK = 4;

/**
 * The filter that finds the values between the samples: zero crossings on each side, and the shape of its window. The
 * same as in ffmpeg, because for sound close to half the sample rate no two of these filters agree.
 */
const REACH = 16;
const KAISER_BETA = 9;
/** Samples that are looked at together. */
const PIECE = 256;

const toLoudness = (energy: number): number => (energy > 0 ? -0.691 + 10 * Math.log10(energy) : -Infinity);
export const toDecibels = (ratio: number): number => (ratio > 0 ? 20 * Math.log10(ratio) : -Infinity);
export const fromDecibels = (decibels: number): number => 10 ** (decibels / 20);

interface Biquad {
  b0: number; b1: number; b2: number; a1: number; a2: number;
}

/**
 * The two filters of the standard: the head raises the highs, and low sound seems softer. It gives their numbers for
 * 48 kHz only; these are the analogue filters behind them, for any rate.
 */
function weighting(rate: number): [Biquad, Biquad] {
  const shelf = (() => {
    const k = Math.tan((Math.PI * 1681.974450955533) / rate);
    const q = 0.7071752369554196;
    const high = 10 ** (3.999843853973347 / 20);
    const band = high ** 0.4996667741545416;
    const a0 = 1 + k / q + k * k;
    return {
      b0: (high + (band * k) / q + k * k) / a0, b1: (2 * (k * k - high)) / a0, b2: (high - (band * k) / q + k * k) / a0,
      a1: (2 * (k * k - 1)) / a0, a2: (1 - k / q + k * k) / a0,
    };
  })();
  const k = Math.tan((Math.PI * 38.13547087602444) / rate);
  const q = 0.5003270373238773;
  const a0 = 1 + k / q + k * k;
  return [shelf, { b0: 1, b1: -2, b2: 1, a1: (2 * (k * k - 1)) / a0, a2: (1 - k / q + k * k) / a0 }];
}

class Channel {
  private readonly state = new Float64Array(6);

  constructor(private readonly filters: readonly [Biquad, Biquad]) {}

  /** The sum of the squares of the weighted samples. */
  energy(samples: Float32Array, from: number, to: number): number {
    const [f, g] = this.filters;
    let [x1, x2, y1, y2, z1, z2] = this.state as unknown as [number, number, number, number, number, number];
    let sum = 0;
    for (let i = from; i < to; i++) {
      const x = samples[i]!;
      const y = f.b0 * x + f.b1 * x1 + f.b2 * x2 - f.a1 * y1 - f.a2 * y2;
      const z = g.b0 * y + g.b1 * y1 + g.b2 * y2 - g.a1 * z1 - g.a2 * z2;
      x2 = x1; x1 = x;
      y2 = y1; y1 = y;
      z2 = z1; z1 = z;
      sum += z * z;
    }
    this.state.set([x1, x2, y1, y2, z1, z2]);
    return sum;
  }
}

/** A filter for each place between two samples at which the wave is looked at. */
function betweenSamples(rate: number): Float64Array[] {
  // Four times the rate, as the standard wants for 48 kHz; at double that rate, twice will do.
  const factor = rate >= 88_200 ? 2 : 4;
  return Array.from({ length: factor - 1 }, (_, n) => {
    const shift = (n + 1) / factor;
    const taps = Float64Array.from({ length: 2 * REACH }, (_, i) => {
      const x = i - REACH + 1 - shift;
      return (Math.sin(Math.PI * x) / (Math.PI * x)) * besselI0(KAISER_BETA * Math.sqrt(1 - (x / REACH) ** 2));
    });
    const sum = taps.reduce((a, b) => a + b, 0);
    return taps.map((t) => t / sum);
  });
}

/** Follows the peak of one channel. Pieces that cannot contain a higher one are skipped, which are nearly all. */
class PeakFinder {
  private readonly between: Float64Array[];
  /** What the filters can make of a sample at most. */
  private readonly most: number;
  /** The end of what came before, and the piece after it. */
  private readonly window = new Float32Array(2 * REACH + PIECE);
  private filled = 2 * REACH;
  peak = 0;

  constructor(rate: number) {
    this.between = betweenSamples(rate);
    this.most = Math.max(...this.between.map((taps) => taps.reduce((sum, t) => sum + Math.abs(t), 0)));
  }

  add(samples: Float32Array): void {
    for (let at = 0; at < samples.length;) {
      const count = Math.min(samples.length - at, this.window.length - this.filled);
      this.window.set(samples.subarray(at, at + count), this.filled);
      this.filled += count;
      at += count;
      if (this.filled === this.window.length) this.search();
    }
  }

  /** The last samples have to come past the middle of the filters. */
  finish(): void {
    this.add(new Float32Array(REACH + PIECE));
  }

  private search(): void {
    const { window, between } = this;
    let highest = 0;
    for (const v of window) highest = Math.max(highest, Math.abs(v));
    this.peak = Math.max(this.peak, highest);
    if (highest * this.most > this.peak) {
      for (let i = 0; i < PIECE; i++) {
        for (const taps of between) {
          let sum = 0;
          for (let t = 0; t < taps.length; t++) sum += taps[t]! * window[i + t]!;
          this.peak = Math.max(this.peak, Math.abs(sum));
        }
      }
    }
    window.copyWithin(0, PIECE);
    this.filled = 2 * REACH;
  }
}

/** Takes sound of any length in pieces; the memory it needs grows by ten numbers a second. */
export class LoudnessMeter {
  private readonly channels: { weighted: Channel; peak: PeakFinder }[];
  private readonly hop: number;
  /** Energy of each tenth of a second, all channels together. */
  private readonly hops: number[] = [];
  private energy = 0;
  private position = 0;

  constructor(rate: number, channels = 2) {
    const filters = weighting(rate);
    this.hop = Math.round(rate * HOP);
    this.channels = Array.from({ length: channels }, () => ({ weighted: new Channel(filters), peak: new PeakFinder(rate) }));
  }

  /** One array per channel, all of the same length. */
  add(samples: readonly Float32Array[]): void {
    const length = samples[0]?.length ?? 0;
    for (let at = 0; at < length;) {
      const end = Math.min(length, at + this.hop - this.position);
      this.channels.forEach(({ weighted }, c) => { this.energy += weighted.energy(samples[c]!, at, end); });
      this.position += end - at;
      at = end;
      if (this.position < this.hop) continue;
      this.hops.push(this.energy);
      this.energy = 0;
      this.position = 0;
    }
    this.channels.forEach(({ peak }, c) => peak.add(samples[c]!));
  }

  /** After this nothing can be added any more. */
  finish(): Loudness {
    for (const { peak } of this.channels) peak.finish();
    return {
      integrated: gated(this.blocks()),
      truePeak: toDecibels(Math.max(...this.channels.map((c) => c.peak.peak))),
    };
  }

  /** Mean energy of each block. The standard leaves out one that is not complete, which would be all of a very short sound. */
  private blocks(): number[] {
    const { hops, hop } = this;
    if (hops.length < HOPS_PER_BLOCK) {
      const samples = hops.length * hop + this.position;
      return samples > 0 ? [(hops.reduce((a, b) => a + b, 0) + this.energy) / samples] : [];
    }
    const blocks: number[] = [];
    for (let i = HOPS_PER_BLOCK; i <= hops.length; i++) {
      let sum = 0;
      for (let j = i - HOPS_PER_BLOCK; j < i; j++) sum += hops[j]!;
      blocks.push(sum / (HOPS_PER_BLOCK * hop));
    }
    return blocks;
  }
}

const mean = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0) / values.length;

function gated(blocks: readonly number[]): number {
  const loud = blocks.filter((energy) => toLoudness(energy) > ABSOLUTE_GATE);
  if (loud.length === 0) return -Infinity;
  const gate = toLoudness(mean(loud)) + RELATIVE_GATE;
  return toLoudness(mean(loud.filter((energy) => toLoudness(energy) > gate)));
}

/** dBTP that nothing is raised above: codecs that lose something, and converters, add a little to the peaks. */
export const PEAK_LIMIT = -1;

/** What to aim for: a loudness in LUFS, or the highest peak that is allowed. */
export type NormaliseTarget = number | 'peak';

/** Decibels that bring a sound to the target. Less than wanted when its peaks would go over the limit. */
export function gainFor({ integrated, truePeak }: Loudness, target: NormaliseTarget): { gain: number; limitedByPeak: boolean } {
  const room = PEAK_LIMIT - truePeak;
  if (target === 'peak') return { gain: room, limitedByPeak: false };
  const wanted = target - integrated;
  return { gain: Math.min(wanted, room), limitedByPeak: wanted > room + 0.05 };
}
