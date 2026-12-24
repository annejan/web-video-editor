/**
 * The modified discrete cosine transform of AAC, over 2 × `size` samples:
 * X[k] = 2 Σ z[n] cos(π/size (n + 1/2 + size/2)(k + 1/2)).
 *
 * The samples are folded to `size` values, whose DCT-IV takes a complex Fourier transform of half that length.
 */
export class Mdct {
  private readonly half: number;
  private readonly twiddleRe: Float64Array;
  private readonly twiddleIm: Float64Array;
  private readonly fft: Fft;
  private readonly folded: Float64Array;

  constructor(readonly size: number) {
    this.half = size / 2;
    this.fft = new Fft(this.half);
    this.folded = new Float64Array(size);
    this.twiddleRe = new Float64Array(this.half);
    this.twiddleIm = new Float64Array(this.half);
    for (let n = 0; n < this.half; n++) {
      const angle = (-Math.PI * (8 * n + 1)) / (8 * size);
      this.twiddleRe[n] = Math.cos(angle);
      this.twiddleIm[n] = Math.sin(angle);
    }
  }

  /** `samples` are windowed already; `size` values are written to `out` from `at` on. */
  transform(samples: Float64Array, out: Float64Array, at = 0): void {
    const { size, half, folded, twiddleRe, twiddleIm } = this;
    const { re, im, reversed } = this.fft;
    for (let n = 0; n < half; n++) {
      folded[n] = -samples[size + half - 1 - n]! - samples[size + half + n]!;
      folded[half + n] = samples[n]! - samples[size - 1 - n]!;
    }
    for (let n = 0; n < half; n++) {
      const a = folded[2 * n]!;
      const b = folded[size - 1 - 2 * n]!;
      const c = twiddleRe[n]!;
      const s = twiddleIm[n]!;
      const to = reversed[n]!;
      re[to] = a * c - b * s;
      im[to] = a * s + b * c;
    }
    this.fft.run();
    for (let k = 0; k < half; k++) {
      const a = re[k]!;
      const b = im[k]!;
      const c = twiddleRe[k]!;
      const s = twiddleIm[k]!;
      out[at + 2 * k] = 2 * (a * c - b * s);
      out[at + size - 1 - 2 * k] = -2 * (a * s + b * c);
    }
  }
}

/** Complex Fourier transform in place. The input goes to `re` and `im` at the places that `reversed` gives. */
class Fft {
  readonly re: Float64Array;
  readonly im: Float64Array;
  readonly reversed: Uint16Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;

  constructor(private readonly size: number) {
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    this.cos = Float64Array.from({ length: size / 2 }, (_, i) => Math.cos((-2 * Math.PI * i) / size));
    this.sin = Float64Array.from({ length: size / 2 }, (_, i) => Math.sin((-2 * Math.PI * i) / size));
    this.reversed = new Uint16Array(size);
    const top = Math.log2(size) - 1;
    for (let i = 0; i < size; i++) this.reversed[i] = (this.reversed[i >> 1]! >> 1) | ((i & 1) << top);
  }

  run(): void {
    const { size, re, im, cos, sin } = this;
    // The first two stages need no multiplications.
    for (let i = 0; i < size; i += 4) {
      const ar = re[i]! + re[i + 1]!;
      const ai = im[i]! + im[i + 1]!;
      const br = re[i]! - re[i + 1]!;
      const bi = im[i]! - im[i + 1]!;
      const cr = re[i + 2]! + re[i + 3]!;
      const ci = im[i + 2]! + im[i + 3]!;
      const dr = im[i + 2]! - im[i + 3]!;
      const di = re[i + 3]! - re[i + 2]!;
      re[i] = ar + cr;
      im[i] = ai + ci;
      re[i + 1] = br + dr;
      im[i + 1] = bi + di;
      re[i + 2] = ar - cr;
      im[i + 2] = ai - ci;
      re[i + 3] = br - dr;
      im[i + 3] = bi - di;
    }
    for (let half = 4; half < size; half *= 2) {
      const step = size / (2 * half);
      for (let j = 0, w = 0; j < half; j++, w += step) {
        const c = cos[w]!;
        const s = sin[w]!;
        for (let p = j; p < size; p += 2 * half) {
          const q = p + half;
          const tr = re[q]! * c - im[q]! * s;
          const ti = re[q]! * s + im[q]! * c;
          re[q] = re[p]! - tr;
          im[q] = im[p]! - ti;
          re[p] = re[p]! + tr;
          im[p] = im[p]! + ti;
        }
      }
    }
  }
}

/** The rising half of a Kaiser-Bessel derived window. The standard prescribes an alpha of 4 for long and 6 for short blocks. */
export function kbdSlope(size: number, alpha: number): Float64Array {
  const bessel = (x: number): number => {
    let sum = 1;
    let term = 1;
    for (let k = 1; term > sum * 1e-17; k++) {
      term *= (x / (2 * k)) ** 2;
      sum += term;
    }
    return sum;
  };
  const kernel = Array.from({ length: size + 1 }, (_, n) => bessel(Math.PI * alpha * Math.sqrt(1 - ((2 * n) / size - 1) ** 2)));
  const total = kernel.reduce((a, b) => a + b, 0);
  let sum = 0;
  return Float64Array.from({ length: size }, (_, n) => Math.sqrt((sum += kernel[n]!) / total));
}
