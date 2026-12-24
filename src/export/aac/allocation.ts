import { type ChannelData, overhead, type PacketData } from './bitstream';
import type { BlockType } from './blocks';
import { type Layout, MAX_BANDS } from './layout';
import { Quantiser, SCALE_FACTORS } from './quantiser';
import { scaleFactorBits, SectionChooser, SILENT } from './sections';
import { FRAME, MAX_SCALE_FACTOR_STEP, SCALE_FACTOR_OFFSET } from './tables';
import { ScaleFactorTrellis } from './trellis';

/** The range of the coarseness: far below audible noise, and so coarse that nothing is left. */
export const FINEST = -60;
export const COARSEST = 100;
/** The noise in an audible band stays below this share of its energy: a hole in the spectrum is worse than noise. */
const MOST_NOISE = 0.4;
/** From this coarseness on bands are left out, the highest first, until at the coarsest there are none. */
const NARROWER_FROM = 30;
/** How much more of the extra noise goes to loud bands: 0 is the same loudness for all, 1 the same distance to the mask. */
const TILT = 0.3;
const SEARCH_STEPS = 6;

/** One channel while its bits are being divided. */
class ChannelPlan implements ChannelData {
  readonly quantiser = new Quantiser();
  readonly scaleFactors = new Int32Array(MAX_BANDS);
  readonly books = new Uint8Array(MAX_BANDS);
  readonly values = new Int32Array(FRAME);
  /** The noise that is not heard, per band. */
  readonly allowed = new Float64Array(MAX_BANDS);
  /** The fourth root of `allowed`, which goes with how loud that noise would be on its own. */
  private readonly loudness = new Float64Array(MAX_BANDS);
  /** The share of each band in extra noise. */
  private readonly shares = new Float64Array(MAX_BANDS);
  /** Bands per group up to the last one with audible content. */
  private audible = 0;
  private readonly noise = new Float64Array(MAX_BANDS);
  private readonly trellis = new ScaleFactorTrellis();

  load(spectrum: Float64Array, layout: Layout): void {
    this.quantiser.load(spectrum, layout);
    for (let b = 0; b < layout.bandCount; b++) this.loudness[b] = Math.sqrt(Math.sqrt(this.allowed[b]!));
  }

  /** Adds the loudness of the noise allowed in the bands with audible content. */
  addLoudness(sum: { total: number; count: number }): void {
    const { bandCount, bandsPerGroup } = this.quantiser.layout;
    this.audible = 0;
    for (let b = 0; b < bandCount; b++) {
      if (this.quantiser.energy[b]! <= this.allowed[b]!) continue;
      this.audible = Math.max(this.audible, (b % bandsPerGroup) + 1);
      sum.total += this.loudness[b]!;
      sum.count++;
    }
  }

  setUsualLoudness(usual: number): void {
    for (let b = 0; b < this.quantiser.layout.bandCount; b++) this.shares[b] = usual * (this.loudness[b]! / usual) ** TILT;
  }

  /**
   * Chooses the scale factors. A `coarseness` of 0 gives the noise that is just not heard. Below it the noise is that
   * much lower everywhere, in steps of 3 dB; above it every band gets extra noise, measured in loudness.
   */
  pick(coarseness: number): void {
    const { quantiser, scaleFactors, allowed, loudness, shares } = this;
    const finer = 2 ** Math.min(0, coarseness);
    const extra = 2 ** (Math.max(0, coarseness) / 4) - 1;
    const { bandCount, bandsPerGroup } = quantiser.layout;
    const width = this.audible * Math.min(1, (COARSEST - coarseness) / (COARSEST - NARROWER_FROM));
    for (let b = 0; b < bandCount; b++) {
      const energy = quantiser.energy[b]!;
      let noise = allowed[b]! * finer;
      if (extra > 0) noise = Math.max(noise, Math.min((loudness[b]! + shares[b]! * extra) ** 4, energy * MOST_NOISE));
      this.noise[b] = noise;
      scaleFactors[b] = energy <= noise || (coarseness > NARROWER_FROM && b % bandsPerGroup >= width) ? SILENT : this.search(b, noise);
    }
    this.trellis.improve(quantiser, scaleFactors, this.noise);
    for (let b = 0; b < bandCount; b++) if (scaleFactors[b] !== SILENT) scaleFactors[b] = this.unlessEmpty(b, scaleFactors[b]!);
    while (this.limitSteps(0, 1) || this.limitSteps(bandCount - 1, -1));
  }

  /** The coarsest scale factor near the estimate that keeps the noise of a band below `noise`. */
  private search(band: number, noise: number): number {
    const { quantiser } = this;
    const lowest = quantiser.lowest[band]!;
    // The noise of a power-law quantiser with uniform errors, solved for the scale factor.
    const guess = Math.round(SCALE_FACTOR_OFFSET + (8 / 3) * Math.log2((6.75 * noise) / quantiser.roots[band]!));
    let s = Math.max(lowest, Math.min(SCALE_FACTORS - 1, guess));
    const fits = (scaleFactor: number): boolean => quantiser.noise[quantiser.look(band, scaleFactor)]! <= noise;
    if (fits(s)) {
      for (let i = 0; i < SEARCH_STEPS && s < SCALE_FACTORS - 1 && fits(s + 1); i++) s++;
    } else {
      for (let i = 0; i < SEARCH_STEPS && s > lowest; i++) if (fits(--s)) break;
    }
    return this.unlessEmpty(band, s);
  }

  private unlessEmpty(band: number, scaleFactor: number): number {
    return this.quantiser.fewest[this.quantiser.look(band, scaleFactor)] === 0 ? SILENT : scaleFactor;
  }

  /**
   * Neighbours may differ by 60 at most. The lower one gives way: beside a sound that much louder its noise is hidden.
   * Goes through the bands in one direction and returns whether anything changed.
   */
  private limitSteps(from: number, step: number): boolean {
    const { scaleFactors } = this;
    let changed = false;
    let last = SILENT;
    for (let b = from; b >= 0 && b < this.quantiser.layout.bandCount; b += step) {
      if (scaleFactors[b] === SILENT) continue;
      if (last !== SILENT && scaleFactors[b]! < last - MAX_SCALE_FACTOR_STEP) {
        changed = true;
        scaleFactors[b] = this.unlessEmpty(b, last - MAX_SCALE_FACTOR_STEP);
        if (scaleFactors[b] === SILENT) continue;
      }
      last = scaleFactors[b]!;
    }
    return changed;
  }

  /** The number of bands per group up to the last one with content. */
  lastBand(): number {
    const { groups, bandsPerGroup } = this.quantiser.layout;
    let last = 0;
    for (let g = 0; g < groups.length; g++) {
      for (let b = bandsPerGroup - 1; b >= last; b--) if (this.scaleFactors[g * bandsPerGroup + b] !== SILENT) last = b + 1;
    }
    return last;
  }

  quantise(): void {
    this.values.fill(0);
    for (let b = 0; b < this.quantiser.layout.bandCount; b++) {
      if (this.scaleFactors[b] !== SILENT) this.quantiser.quantise(b, this.scaleFactors[b]!, this.values);
    }
  }
}

/** Divides the bits of a packet over its channels and bands. */
export class Allocation implements PacketData {
  readonly channels: readonly ChannelPlan[];
  readonly midSide = new Uint8Array(MAX_BANDS);
  layout!: Layout;
  blockType!: BlockType;
  maxBand = 0;
  private readonly sections = new SectionChooser();

  constructor(channels: number) {
    this.channels = Array.from({ length: channels }, () => new ChannelPlan());
  }

  /** Takes the spectra in stream order. `allowed` of each channel must be filled in. */
  load(spectra: readonly Float64Array[], layout: Layout, blockType: BlockType): void {
    this.layout = layout;
    this.blockType = blockType;
    const sum = { total: 0, count: 0 };
    this.channels.forEach((channel, c) => {
      channel.load(spectra[c]!, layout);
      channel.addLoudness(sum);
    });
    const usual = sum.count > 0 ? sum.total / sum.count : 1;
    for (const channel of this.channels) channel.setUsualLoudness(usual);
  }

  /** Chooses scale factors and code books for a coarseness, and returns the bits that the packet then takes. */
  plan(coarseness: number): number {
    this.maxBand = 0;
    for (const channel of this.channels) {
      channel.pick(coarseness);
      this.maxBand = Math.max(this.maxBand, channel.lastBand());
    }
    let bits = 0;
    for (const channel of this.channels) {
      bits += this.sections.choose(channel.quantiser, channel.scaleFactors, this.maxBand, channel.books);
      bits += scaleFactorBits(this.layout, channel.scaleFactors, channel.books, this.maxBand);
    }
    return bits + overhead(this);
  }

  quantise(): void {
    for (const channel of this.channels) channel.quantise();
  }
}
