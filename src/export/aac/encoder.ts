import { Allocation } from './allocation';
import { BitWriter } from './bit-writer';
import { writePacket } from './bitstream';
import {
  AttackDetector, blockType, type BlockType, groupBlocks, RESOLVED_FROM, SHORT_BLOCKS, START_BLOCK, STOP_BLOCK,
} from './blocks';
import { type Layout, longLayout, MAX_BANDS, shortLayout } from './layout';
import { Masking } from './masking';
import { kbdSlope, Mdct } from './mdct';
import { RateControl } from './rate-control';
import { type Bands, bandsOf, FRAME, MAX_CHANNEL_BITS, SHORT, SHORT_COUNT } from './tables';

export interface EncoderConfig {
  sampleRate: number;
  /** 1 or 2. */
  channels: number;
  /** Bits per second for all channels together. */
  bitrate: number;
}

const FULL_SCALE = 32768;
/** Samples beyond this are cut off: the mix can exceed full scale, but not by a factor like this. */
const LOUDEST = 16;

const KBD = 1 === 1;

/** What is worth sending, in hertz, for a bitrate per channel: more bandwidth than bits makes everything worse. */
const BANDWIDTHS: readonly (readonly [bitrate: number, hertz: number])[] = [
  [16_000, 6500], [24_000, 9000], [32_000, 11_500], [40_000, 13_500], [48_000, 15_500], [64_000, 17_000], [80_000, 18_500],
  [96_000, 20_000],
];

export function bandwidth(bitratePerChannel: number): number {
  let [lastRate, lastHertz] = BANDWIDTHS[0]!;
  if (bitratePerChannel <= lastRate) return lastHertz;
  for (const [rate, hertz] of BANDWIDTHS) {
    if (bitratePerChannel < rate) return lastHertz + ((hertz - lastHertz) * (bitratePerChannel - lastRate)) / (rate - lastRate);
    lastRate = rate;
    lastHertz = hertz;
  }
  return lastHertz;
}

/** One channel's samples and spectrum. */
class Channel {
  /** Three blocks: the two under the window and the next one, in which an attack may come. */
  readonly samples = new Float64Array(3 * FRAME);
  /** The blocks as they were transformed, one after the other. */
  readonly spectrum = new Float64Array(FRAME);
  /** In stream order. */
  readonly sorted = new Float64Array(FRAME);
  readonly detector = new AttackDetector();
  readonly masking: Masking;

  constructor(bands: Bands, sampleRate: number) {
    this.masking = new Masking(bands.long, bands.short, FRAME, sampleRate);
  }

  push(input: Float32Array, from: number, count: number): void {
    const { samples } = this;
    samples.copyWithin(0, FRAME);
    for (let i = 0; i < count; i++) {
      const x = input[from + i]!;
      // NaN fails both comparisons and becomes silence.
      samples[2 * FRAME + i] = x > -LOUDEST && x < LOUDEST ? x * FULL_SCALE : x >= LOUDEST ? LOUDEST * FULL_SCALE : x <= -LOUDEST ? -LOUDEST * FULL_SCALE : 0;
    }
    samples.fill(0, 2 * FRAME + count);
  }

  sort({ order }: Layout): void {
    if (!order) this.sorted.set(this.spectrum);
    else for (let i = 0; i < FRAME; i++) this.sorted[i] = this.spectrum[order[i]!]!;
  }
}

/**
 * Encodes to AAC-LC. Every packet stands for 1024 samples per channel. The first packet only prepares the decoder: what
 * it decodes to comes before the first sample, so the sound begins 1024 samples into the decoded stream.
 */
export class AacEncoder {
  private readonly bands: Bands;
  private readonly channels: readonly Channel[];
  private readonly longBlock = new Mdct(FRAME);
  private readonly shortBlock = new Mdct(SHORT);
  private readonly longSlope = kbdSlope(FRAME, 4);
  private readonly shortSlope = kbdSlope(SHORT, 6);
  private readonly windowed = new Float64Array(2 * FRAME);
  private readonly long: Layout;
  private readonly shortLayouts = new Map<number, Layout>();
  private readonly allocation: Allocation;
  private readonly rate: RateControl;
  private readonly out: BitWriter;
  /** Lines from here on are left out. */
  private readonly cutoff: number;
  private readonly cutoffShort: number;
  /** Samples that do not fill a block yet. */
  private readonly waiting: Float32Array[];
  private waitingCount = 0;
  private blocks = 0;
  private samplesIn = 0;
  private previousShort = false;
  private attack = -1;

  constructor({ sampleRate, channels, bitrate }: EncoderConfig) {
    if (channels !== 1 && channels !== 2) throw new Error('This encoder takes one or two channels.');
    this.bands = bandsOf(sampleRate);
    this.long = longLayout(this.bands.long);
    this.channels = Array.from({ length: channels }, () => new Channel(this.bands, sampleRate));
    this.waiting = Array.from({ length: channels }, () => new Float32Array(FRAME));
    this.allocation = new Allocation(channels);
    this.rate = new RateControl(bitrate, sampleRate, channels);
    this.out = new BitWriter((MAX_CHANNEL_BITS * channels) / 8 + 64);
    const share = bandwidth(bitrate / channels) / (sampleRate / 2);
    this.cutoff = Math.min(FRAME, Math.round(share * FRAME));
    this.cutoffShort = Math.min(SHORT, Math.round(share * SHORT));
  }

  /** Takes samples, one array per channel, and calls `emit` for every packet that is finished. */
  encode(input: readonly Float32Array[], emit: (packet: Uint8Array<ArrayBuffer>) => void): void {
    const length = input[0]!.length;
    this.samplesIn += length;
    for (let at = 0; at < length;) {
      const count = Math.min(FRAME - this.waitingCount, length - at);
      this.waiting.forEach((waiting, c) => waiting.set(input[c]!.subarray(at, at + count), this.waitingCount));
      this.waitingCount += count;
      at += count;
      if (this.waitingCount === FRAME) this.block(emit);
    }
  }

  /** Encodes what is left, with silence after it, so that the decoder gives back every sample. */
  flush(emit: (packet: Uint8Array<ArrayBuffer>) => void): void {
    if (this.samplesIn === 0) return;
    const packets = Math.ceil(this.samplesIn / FRAME) + 1;
    while (this.blocks <= packets) this.block(emit);
  }

  private block(emit: (packet: Uint8Array<ArrayBuffer>) => void): void {
    this.channels.forEach((channel, c) => channel.push(this.waiting[c]!, 0, this.waitingCount));
    this.waitingCount = 0;
    this.blocks++;
    // The window of a packet lies over two blocks, and the block after them decides on its shape.
    let nextAttack = -1;
    for (const channel of this.channels) {
      const found = channel.detector.next(channel.samples, FRAME + RESOLVED_FROM);
      if (found >= 0 && (nextAttack < 0 || found < nextAttack)) nextAttack = found;
    }
    if (this.blocks > 1) emit(this.packet(this.attack, nextAttack));
    this.attack = nextAttack;
  }

  private packet(attack: number, nextAttack: number): Uint8Array<ArrayBuffer> {
    const type = blockType(this.previousShort, attack >= 0, nextAttack >= 0);
    this.previousShort = type === SHORT_BLOCKS;
    const layout = type === SHORT_BLOCKS ? this.shortLayout(groupBlocks(attack)) : this.long;
    this.channels.forEach((channel, c) => {
      if (type === SHORT_BLOCKS) this.transformShort(channel);
      else this.transformLong(channel, type);
      channel.masking.thresholds(channel.spectrum, layout, this.allocation.channels[c]!.allowed);
      channel.sort(layout);
    });
    if (this.channels.length === 2) this.chooseMidSide(layout);
    this.allocation.load(this.channels.map((c) => c.sorted), layout, type);
    this.rate.fit((coarseness) => this.allocation.plan(coarseness));
    this.allocation.quantise();
    return writePacket(this.out, this.allocation);
  }

  private shortLayout(groups: number[]): Layout {
    const key = groups.reduce((sum, blocks) => sum * 9 + blocks, 0);
    let layout = this.shortLayouts.get(key);
    if (!layout) this.shortLayouts.set(key, (layout = shortLayout(this.bands.short, groups)));
    return layout;
  }

  private transformLong({ samples, spectrum }: Channel, type: BlockType): void {
    const { windowed, longSlope, shortSlope } = this;
    const flat = RESOLVED_FROM - SHORT;
    if (type === STOP_BLOCK) {
      windowed.fill(0, 0, flat);
      for (let i = 0; i < SHORT; i++) windowed[flat + i] = samples[flat + i]! * shortSlope[i]!;
      for (let i = flat + SHORT; i < FRAME; i++) windowed[i] = samples[i]!;
    } else for (let i = 0; i < FRAME; i++) windowed[i] = samples[i]! * longSlope[i]!;
    const last = 2 * FRAME - 1;
    if (type === START_BLOCK) {
      windowed.fill(0, last + 1 - flat, last + 1);
      for (let i = 0; i < SHORT; i++) windowed[last - flat - i] = samples[last - flat - i]! * shortSlope[i]!;
      for (let i = flat + SHORT; i < FRAME; i++) windowed[last - i] = samples[last - i]!;
    } else for (let i = 0; i < FRAME; i++) windowed[last - i] = samples[last - i]! * longSlope[i]!;
    this.longBlock.transform(windowed, spectrum);
    spectrum.fill(0, this.cutoff);
  }

  private transformShort({ samples, spectrum }: Channel): void {
    const { windowed, shortSlope } = this;
    for (let block = 0; block < SHORT_COUNT; block++) {
      const from = RESOLVED_FROM - SHORT + block * SHORT;
      for (let i = 0; i < SHORT; i++) {
        windowed[i] = samples[from + i]! * shortSlope[i]!;
        windowed[2 * SHORT - 1 - i] = samples[from + 2 * SHORT - 1 - i]! * shortSlope[i]!;
      }
      this.shortBlock.transform(windowed, spectrum, block * SHORT);
      spectrum.fill(0, block * SHORT + this.cutoffShort, (block + 1) * SHORT);
    }
  }

  /** Turns left and right into their middle and side in the bands where that takes fewer bits. */
  private chooseMidSide({ starts, bandCount }: Layout): void {
    const [left, right] = this.channels.map((c) => c.sorted) as [Float64Array, Float64Array];
    const [allowedLeft, allowedRight] = this.allocation.channels.map((c) => c.allowed) as [Float64Array, Float64Array];
    // Proportional to 2 to the power of the bits per line.
    const demand = (energy: number, allowed: number) => 1 + energy / allowed;
    for (let b = 0; b < bandCount; b++) {
      let ll = 0;
      let rr = 0;
      let lr = 0;
      for (let i = starts[b]!; i < starts[b + 1]!; i++) {
        ll += left[i]! * left[i]!;
        rr += right[i]! * right[i]!;
        lr += left[i]! * right[i]!;
      }
      // Noise in either of the two comes out on both sides.
      const allowed = Math.min(allowedLeft[b]!, allowedRight[b]!) / 2;
      const middle = (ll + rr + 2 * lr) / 4;
      const side = Math.max(0, (ll + rr - 2 * lr) / 4);
      const better = demand(middle, allowed) * demand(side, allowed) < demand(ll, allowedLeft[b]!) * demand(rr, allowedRight[b]!);
      this.allocation.midSide[b] = better ? 1 : 0;
      if (!better) continue;
      allowedLeft[b] = allowed;
      allowedRight[b] = allowed;
      for (let i = starts[b]!; i < starts[b + 1]!; i++) {
        const l = left[i]!;
        const r = right[i]!;
        left[i] = (l + r) / 2;
        right[i] = (l - r) / 2;
      }
    }
    this.allocation.midSide.fill(0, bandCount, MAX_BANDS);
  }
}
