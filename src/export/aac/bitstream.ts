import type { BitWriter } from './bit-writer';
import { type BlockType, SHORT_BLOCKS } from './blocks';
import { scaleFactorBook, spectrumBooks } from './codebooks';
import type { Layout } from './layout';
import { MAX_SCALE_FACTOR_STEP } from './tables';
import { signedIndex4 } from './quantiser';
import { eachScaleFactor, globalGain, lengthField } from './sections';

/** Everything about one channel that ends up in the packet. */
export interface ChannelData {
  readonly scaleFactors: Int32Array;
  readonly books: Uint8Array;
  readonly values: Int32Array;
}

export interface PacketData {
  readonly layout: Layout;
  readonly blockType: BlockType;
  /** Bands per group that are sent. */
  readonly maxBand: number;
  readonly channels: readonly ChannelData[];
  /** For two channels: the bands that hold middle and side. */
  readonly midSide: Uint8Array;
}

const SINGLE_CHANNEL = 0;
const CHANNEL_PAIR = 1;
const END = 7;

/** 0: no band, 1: some, 2: all of them hold middle and side. */
function midSideMask({ layout, maxBand, midSide }: PacketData): number {
  let used = 0;
  for (let g = 0; g < layout.groups.length; g++) {
    for (let b = 0; b < maxBand; b++) used += midSide[g * layout.bandsPerGroup + b]!;
  }
  if (used === 0) return 0;
  return used === maxBand * layout.groups.length ? 2 : 1;
}

/** Bits of everything except sections, scale factors and spectrum. */
export function overhead(packet: PacketData): number {
  const info = packet.layout.short ? 15 : 11;
  const channel = 8 + 3;
  if (packet.channels.length === 1) return 7 + info + channel + 3;
  const mask = midSideMask(packet) === 1 ? packet.maxBand * packet.layout.groups.length : 0;
  return 8 + info + 2 + mask + 2 * channel + 3;
}

/** A complete raw_data_block. */
export function writePacket(out: BitWriter, packet: PacketData): Uint8Array<ArrayBuffer> {
  if (packet.channels.length === 1) {
    out.put(SINGLE_CHANNEL, 3);
    out.put(0, 4);
    writeChannel(out, packet, packet.channels[0]!, false);
  } else {
    out.put(CHANNEL_PAIR, 3);
    out.put(0, 4);
    out.put(1, 1); // Both channels have the same windows.
    writeInfo(out, packet);
    const mask = midSideMask(packet);
    out.put(mask, 2);
    if (mask === 1) {
      for (let g = 0; g < packet.layout.groups.length; g++) {
        for (let b = 0; b < packet.maxBand; b++) out.put(packet.midSide[g * packet.layout.bandsPerGroup + b]!, 1);
      }
    }
    for (const channel of packet.channels) writeChannel(out, packet, channel, true);
  }
  out.put(END, 3);
  return out.finish();
}

function writeInfo(out: BitWriter, { layout, blockType, maxBand }: PacketData): void {
  out.put(0, 1);
  out.put(blockType, 2);
  out.put(1, 1); // Kaiser-Bessel derived windows.
  if (blockType === SHORT_BLOCKS) {
    out.put(maxBand, 4);
    // For each block after the first: does it belong to the same group as the one before?
    let grouping = 0;
    for (const blocks of layout.groups) grouping = (grouping << blocks) | ((1 << (blocks - 1)) - 1);
    out.put(grouping & 0x7f, 7);
  } else {
    out.put(maxBand, 6);
    out.put(0, 1); // No prediction.
  }
}

function writeChannel(out: BitWriter, packet: PacketData, channel: ChannelData, sharedInfo: boolean): void {
  const { layout, maxBand } = packet;
  let last = globalGain(layout, channel.scaleFactors, maxBand);
  out.put(last, 8);
  if (!sharedInfo) writeInfo(out, packet);
  writeSections(out, layout, channel.books, maxBand);
  eachScaleFactor(layout, channel.scaleFactors, channel.books, maxBand, (scaleFactor) => {
    const index = scaleFactor - last + MAX_SCALE_FACTOR_STEP;
    out.put(scaleFactorBook.codes[index]!, scaleFactorBook.bits[index]!);
    last = scaleFactor;
  });
  out.put(0, 3); // No pulses, temporal noise shaping or gain control.
  for (let g = 0; g < layout.groups.length; g++) {
    for (let b = g * layout.bandsPerGroup, end = b + maxBand; b < end; b++) {
      writeSpectrum(out, channel.books[b]!, channel.values, layout.starts[b]!, layout.starts[b + 1]!);
    }
  }
}

function writeSections(out: BitWriter, layout: Layout, books: Uint8Array, maxBand: number): void {
  const { bits, escape } = lengthField(layout.short);
  for (let g = 0; g < layout.groups.length; g++) {
    const first = g * layout.bandsPerGroup;
    for (let b = first; b < first + maxBand;) {
      const book = books[b]!;
      let run = 1;
      while (b + run < first + maxBand && books[b + run] === book) run++;
      b += run;
      out.put(book, 4);
      for (; run >= escape; run -= escape) out.put(escape, bits);
      out.put(run, bits);
    }
  }
}

/** The lines [from, to) with one code book. */
export function writeSpectrum(out: BitWriter, book: number, values: Int32Array, from: number, to: number): void {
  if (book === 0) return;
  const { codes, bits } = spectrumBooks[book]!;
  const code = (index: number) => out.put(codes[index]!, bits[index]!);
  const sign = (value: number) => { if (value !== 0) out.put(value < 0 ? 1 : 0, 1); };
  if (book <= 4) {
    for (let i = from; i < to; i += 4) {
      const [a, b, c, d] = [values[i]!, values[i + 1]!, values[i + 2]!, values[i + 3]!];
      if (book <= 2) code(signedIndex4(a, b, c, d));
      else {
        code(27 * Math.abs(a) + 9 * Math.abs(b) + 3 * Math.abs(c) + Math.abs(d));
        sign(a);
        sign(b);
        sign(c);
        sign(d);
      }
    }
    return;
  }
  const base = book <= 8 ? 8 : book <= 10 ? 13 : 17;
  for (let i = from; i < to; i += 2) {
    const a = values[i]!;
    const b = values[i + 1]!;
    if (book <= 6) {
      code(9 * a + b + 40);
      continue;
    }
    const absA = Math.abs(a);
    const absB = Math.abs(b);
    code(base * Math.min(absA, base - 1) + Math.min(absB, base - 1));
    sign(a);
    sign(b);
    if (book === 11) {
      escape(out, absA);
      escape(out, absB);
    }
  }
}

/** In book 11 the value 16 announces that the real one, from 16 to 8191, follows: ones, a zero, then the bits below the first. */
function escape(out: BitWriter, value: number): void {
  if (value < 16) return;
  const more = 27 - Math.clz32(value);
  out.put((1 << (more + 1)) - 2, more + 1);
  out.put(value - (1 << (more + 4)), more + 4);
}
