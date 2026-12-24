import { spectrumBooks } from './codebooks';
import { type Layout, MAX_BANDS } from './layout';
import { FRAME, MAX_QUANTISED, SCALE_FACTOR_OFFSET } from './tables';

export const BOOKS = 12;
export const SCALE_FACTORS = 256;
/** Stands for "this code book cannot hold these values". */
export const IMPOSSIBLE = 0xffff;
/** Below the usual 0.5, because small values are more frequent than large ones and take fewer bits. */
const ROUNDING = 0.4054;

const POWER_4_3 = Float64Array.from({ length: MAX_QUANTISED + 2 }, (_, q) => q ** (4 / 3));
const STEP = Float64Array.from({ length: SCALE_FACTORS }, (_, s) => 2 ** ((s - SCALE_FACTOR_OFFSET) / 4));
const TO_QUANTISED = Float64Array.from(STEP, (step) => step ** -0.75);
/** The largest |x|^(3/4) that a scale factor of 0 can still hold. */
const PEAK = MAX_QUANTISED + 1 - ROUNDING - 1e-3;

/** The place in books 1 and 2 of four values from -1 to 1. */
export const signedIndex4 = (a: number, b: number, c: number, d: number): number => 27 * a + 9 * b + 3 * c + d + 40;

/** Two books for the same values. Their lengths lie side by side in one number, so that both are added up at once. */
interface BookPair {
  readonly low: number;
  readonly largest: number;
  /** Values a dimension of the book can have. */
  readonly base: number;
  readonly signed: boolean;
  readonly lengths: Uint32Array;
}

/** Bits for the signs of the values that a code word of an unsigned book stands for. */
function signBits(index: number, base: number): number {
  let count = 0;
  for (let rest = index; rest > 0; rest = Math.floor(rest / base)) if (rest % base > 0) count++;
  return count;
}

function bookPair(low: number, largest: number, signed: boolean): BookPair {
  const base = signed ? 2 * largest + 1 : largest + 1;
  const [a, b] = [spectrumBooks[low]!.bits, spectrumBooks[low + 1]!.bits];
  const lengths = Uint32Array.from(a, (bits, i) => {
    const signs = signed ? 0 : signBits(i, base);
    return (bits + signs) | ((b[i]! + signs) << 16);
  });
  return { low, largest, base, signed, lengths };
}

const LENGTHS_1_2 = bookPair(1, 1, true).lengths;
const LENGTHS_3_4 = bookPair(3, 2, false).lengths;
/** The books for pairs of values, except the last one. */
const PAIR_BOOKS = [bookPair(5, 4, true), bookPair(7, 7, false), bookPair(9, 12, false)];
const LENGTHS_11 = Uint32Array.from(spectrumBooks[11]!.bits, (bits, i) => bits + signBits(i, 17));

/** Bits for the value of 16 or more that follows an escape in book 11. */
export const escapeBits = (value: number): number => 2 * (31 - Math.clz32(value)) - 3;

/**
 * The spectrum of one channel, and what each of its bands costs at each scale factor: the noise, and the bits per code
 * book. The search for the best scale factors asks for the same ones over and over, so they are kept.
 */
export class Quantiser {
  layout!: Layout;
  readonly energy = new Float64Array(MAX_BANDS);
  /** Sum of |x|^(1/2) per band: with the noise that is allowed it gives a first guess at the scale factor. */
  readonly roots = new Float64Array(MAX_BANDS);
  /** About how many lines of each band have content. */
  readonly active = new Float64Array(MAX_BANDS);
  /** The lowest scale factor at which the values of a band can still be coded. */
  readonly lowest = new Int32Array(MAX_BANDS);
  /** For each place that `look` returns. */
  readonly noise = new Float64Array(MAX_BANDS * SCALE_FACTORS);
  /** The bits with the best of the smallest books that can hold the values. */
  readonly fewest = new Uint16Array(MAX_BANDS * SCALE_FACTORS);
  /** For each place that `lookAtBooks` returns, the bits with each code book, signs and escapes included. */
  readonly bits = new Uint16Array(MAX_BANDS * SCALE_FACTORS * BOOKS);
  private readonly peaks = new Uint16Array(MAX_BANDS * SCALE_FACTORS);
  /** The spectrum for which a place was filled in, so that nothing needs to be cleared. */
  private readonly looked = new Uint32Array(MAX_BANDS * SCALE_FACTORS);
  private readonly lookedAtBooks = new Uint32Array(MAX_BANDS * SCALE_FACTORS);
  private spectrum = 0;
  private readonly magnitude = new Float64Array(FRAME);
  /** |x|^(3/4). */
  private readonly power = new Float64Array(FRAME);
  private readonly sign = new Int8Array(FRAME);
  private readonly values = new Int32Array(FRAME);

  load(spectrum: Float64Array, layout: Layout): void {
    this.layout = layout;
    this.spectrum++;
    const { starts } = layout;
    for (let b = 0; b < layout.bandCount; b++) {
      let peak = 0;
      let roots = 0;
      let energy = 0;
      for (let i = starts[b]!; i < starts[b + 1]!; i++) {
        const x = Math.abs(spectrum[i]!);
        const root = Math.sqrt(x);
        const power = Math.sqrt(x * root);
        this.magnitude[i] = x;
        this.power[i] = power;
        this.sign[i] = spectrum[i]! < 0 ? -1 : 1;
        roots += root;
        energy += x * x;
        if (power > peak) peak = power;
      }
      this.roots[b] = roots;
      this.energy[b] = energy;
      this.active[b] = energy > 0 ? roots / Math.sqrt(Math.sqrt(energy / (starts[b + 1]! - starts[b]!))) : 0;
      this.lowest[b] = peak > PEAK * STEP[0]! ** 0.75
        ? Math.min(SCALE_FACTORS - 1, Math.ceil(SCALE_FACTOR_OFFSET + (16 / 3) * Math.log2(peak / PEAK))) : 0;
    }
  }

  /** Makes sure that the noise and the fewest bits are known for a band at a scale factor, and returns their place. */
  look(band: number, scaleFactor: number): number {
    const place = band * SCALE_FACTORS + scaleFactor;
    if (this.looked[place] === this.spectrum) return place;
    this.looked[place] = this.spectrum;
    const { magnitude, power, values } = this;
    const from = this.layout.starts[band]!;
    const to = this.layout.starts[band + 1]!;
    const factor = TO_QUANTISED[scaleFactor]!;
    const step = STEP[scaleFactor]!;
    let noise = 0;
    let peak = 0;
    for (let i = from; i < to; i++) {
      const q = (power[i]! * factor + ROUNDING) | 0;
      const error = magnitude[i]! - POWER_4_3[q]! * step;
      noise += error * error;
      values[i] = q;
      if (q > peak) peak = q;
    }
    this.noise[place] = noise;
    this.peaks[place] = peak;
    this.fewest[place] = peak === 0 ? 0 : this.count(from, to, peak);
    return place;
  }

  /** The same for the bits with every code book; the best one for a band depends on its neighbours. */
  lookAtBooks(band: number, scaleFactor: number): number {
    const place = this.look(band, scaleFactor);
    if (this.lookedAtBooks[place] === this.spectrum) return place;
    this.lookedAtBooks[place] = this.spectrum;
    const { power, values, bits } = this;
    const from = this.layout.starts[band]!;
    const to = this.layout.starts[band + 1]!;
    const factor = TO_QUANTISED[scaleFactor]!;
    for (let i = from; i < to; i++) values[i] = (power[i]! * factor + ROUNDING) | 0;
    const peak = this.peaks[place]!;
    const at = place * BOOKS;
    bits.fill(IMPOSSIBLE, at, at + BOOKS);
    if (peak === 0) bits[at] = 0;
    const put = (low: number, both: number) => {
      bits[at + low] = both & 0xffff;
      bits[at + low + 1] = both >>> 16;
    };
    if (peak <= 1) put(1, this.countSignedQuads(from, to));
    if (peak <= 2) put(3, this.countQuads(from, to));
    for (const books of PAIR_BOOKS) if (peak <= books.largest) put(books.low, this.countPairs(from, to, books));
    bits[at + BOOKS - 1] = this.countEscapes(from, to);
    return place;
  }

  /** Writes the signed values of a band to `out`. */
  quantise(band: number, scaleFactor: number, out: Int32Array): void {
    const { starts } = this.layout;
    const factor = TO_QUANTISED[scaleFactor]!;
    for (let i = starts[band]!; i < starts[band + 1]!; i++) out[i] = ((this.power[i]! * factor + ROUNDING) | 0) * this.sign[i]!;
  }

  private count(from: number, to: number, peak: number): number {
    const better = (both: number) => Math.min(both & 0xffff, both >>> 16);
    if (peak <= 1) return Math.min(better(this.countSignedQuads(from, to)), better(this.countQuads(from, to)));
    if (peak <= 2) return better(this.countQuads(from, to));
    for (const books of PAIR_BOOKS) if (peak <= books.largest) return better(this.countPairs(from, to, books));
    return this.countEscapes(from, to);
  }

  private countSignedQuads(from: number, to: number): number {
    const { values, sign } = this;
    let both = 0;
    for (let i = from; i < to; i += 4) {
      both += LENGTHS_1_2[signedIndex4(
        values[i]! * sign[i]!, values[i + 1]! * sign[i + 1]!, values[i + 2]! * sign[i + 2]!, values[i + 3]! * sign[i + 3]!,
      )]!;
    }
    return both;
  }

  private countQuads(from: number, to: number): number {
    const { values } = this;
    let both = 0;
    for (let i = from; i < to; i += 4) both += LENGTHS_3_4[27 * values[i]! + 9 * values[i + 1]! + 3 * values[i + 2]! + values[i + 3]!]!;
    return both;
  }

  private countPairs(from: number, to: number, { lengths, base, signed, largest }: BookPair): number {
    const { values, sign } = this;
    let both = 0;
    if (signed) {
      const zero = (base + 1) * largest;
      for (let i = from; i < to; i += 2) both += lengths[base * values[i]! * sign[i]! + values[i + 1]! * sign[i + 1]! + zero]!;
    } else {
      for (let i = from; i < to; i += 2) both += lengths[base * values[i]! + values[i + 1]!]!;
    }
    return both;
  }

  private countEscapes(from: number, to: number): number {
    const { values } = this;
    let count = 0;
    for (let i = from; i < to; i += 2) {
      let a = values[i]!;
      let b = values[i + 1]!;
      if (a >= 16) {
        count += escapeBits(a);
        a = 16;
      }
      if (b >= 16) {
        count += escapeBits(b);
        b = 16;
      }
      count += LENGTHS_11[17 * a + b]!;
    }
    return count;
  }
}
