import { type Layout, MAX_BANDS } from './layout';
import { SHORT_COUNT } from './tables';

/** Noise this far below a band's own sound is not heard, whatever the sound is: 24 dB. */
const SIGNAL_TO_MASK = 10 ** -2.4;
/** Loud bands hide noise in their neighbours; the effect falls off by so many decibels per Bark. */
const SLOPE_UP = 15;
const SLOPE_DOWN = 30;
const SHORT_SLOPE_UP = 15;
const SHORT_SLOPE_DOWN = 20;
/** The noise allowed may grow by this much from one block to the next, because noise also comes before what hides it. */
const GROWTH = 2;
const GROWTH_FLOOR = 0.01;
/** The loudness at which a full-scale sine is assumed to be played, in decibels. */
const FULL_SCALE_LEVEL = 96;

const bark = (hertz: number): number => 13 * Math.atan(0.00076 * hertz) + 3.5 * Math.atan((hertz / 7500) ** 2);

/** Threshold in quiet, in decibels: the outer and middle ear of ITU-R BS.1387, less steep in the treble than Terhardt's. */
function quiet(hertz: number): number {
  const kHz = Math.max(0.02, hertz / 1000);
  return 3.64 * kHz ** -0.8 - 6.5 * Math.exp(-0.6 * (kHz - 3.3) ** 2) + 1e-3 * kHz ** 3.6;
}

interface Tables {
  readonly bands: readonly number[];
  readonly count: number;
  readonly quiet: Float64Array;
  readonly up: Float64Array;
  readonly down: Float64Array;
}

function makeTables(bands: readonly number[], size: number, sampleRate: number, slopeUp: number, slopeDown: number): Tables {
  const count = bands.length - 1;
  const hertz = (line: number) => (line * sampleRate) / (2 * size);
  const quietest = new Float64Array(count);
  const up = new Float64Array(count);
  const down = new Float64Array(count);
  const centre = (b: number) => bark(hertz((bands[b]! + bands[b + 1]!) / 2));
  for (let b = 0; b < count; b++) {
    let lowest = Infinity;
    for (let k = bands[b]!; k <= bands[b + 1]!; k++) lowest = Math.min(lowest, quiet(hertz(k)));
    // A sine with amplitude A gives the lines of a block an energy of (size · A)².
    quietest[b] = (size * 32768) ** 2 * 10 ** ((lowest - FULL_SCALE_LEVEL) / 10);
    const distance = b > 0 ? centre(b) - centre(b - 1) : 0;
    up[b] = 10 ** ((-slopeUp * distance) / 10);
    down[b] = 10 ** ((-slopeDown * distance) / 10);
  }
  return { bands, count, quiet: quietest, up, down };
}

/** Works out how much noise each band of a channel may have before it is heard. */
export class Masking {
  private readonly long: Tables;
  private readonly short: Tables;
  private readonly allowed = new Float64Array(MAX_BANDS);
  private readonly last: Float64Array;
  /** False when `last` is from a block of the other kind or missing. */
  private lastValid = false;

  constructor(longBands: readonly number[], shortBands: readonly number[], size: number, sampleRate: number) {
    this.long = makeTables(longBands, size, sampleRate, SLOPE_UP, SLOPE_DOWN);
    this.short = makeTables(shortBands, size / SHORT_COUNT, sampleRate, SHORT_SLOPE_UP, SHORT_SLOPE_DOWN);
    this.last = new Float64Array(longBands.length);
  }

  /** `spectrum` holds the blocks one after the other. Writes the noise that each band of the layout may have. */
  thresholds(spectrum: Float64Array, layout: Layout, out: Float64Array): void {
    if (!layout.short) {
      this.block(this.long, spectrum, 0, this.lastValid);
      for (let b = 0; b < this.long.count; b++) out[b] = this.allowed[b]!;
      this.lastValid = true;
      return;
    }
    out.fill(0, 0, layout.bandCount);
    let block = 0;
    layout.groups.forEach((blocks, group) => {
      for (const end = block + blocks; block < end; block++) {
        this.block(this.short, spectrum, (block * spectrum.length) / SHORT_COUNT, block > 0);
        for (let b = 0; b < this.short.count; b++) out[group * this.short.count + b]! += this.allowed[b]!;
      }
    });
    this.lastValid = false;
  }

  /** One block. Leaves the result in `allowed`. */
  private block(tables: Tables, spectrum: Float64Array, at: number, follows: boolean): void {
    const { bands, count, up, down } = tables;
    const { allowed, last } = this;
    for (let b = 0; b < count; b++) {
      let energy = 0;
      for (let k = at + bands[b]!; k < at + bands[b + 1]!; k++) energy += spectrum[k]! * spectrum[k]!;
      allowed[b] = energy * SIGNAL_TO_MASK;
    }
    for (let b = 1; b < count; b++) allowed[b] = Math.max(allowed[b]!, allowed[b - 1]! * up[b]!);
    for (let b = count - 2; b >= 0; b--) allowed[b] = Math.max(allowed[b]!, allowed[b + 1]! * down[b + 1]!);
    for (let b = 0; b < count; b++) {
      const now = Math.max(allowed[b]!, tables.quiet[b]!);
      allowed[b] = follows ? Math.max(now * GROWTH_FLOOR, Math.min(now, GROWTH * last[b]!)) : now;
      last[b] = now;
    }
  }
}
