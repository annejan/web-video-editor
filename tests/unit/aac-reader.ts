import { type Codebook, scaleFactorBook, spectrumBooks } from '../../src/export/aac/codebooks';
import type { Bands } from '../../src/export/aac/tables';

/** Reads AAC-LC packets back, as the standard describes them, to check what the encoder wrote. */

export interface ReadChannel {
  globalGain: number;
  books: number[];
  scaleFactors: number[];
  /** Quantised values, in stream order. */
  values: Int32Array;
  bits: { sections: number; scaleFactors: number; spectrum: number; noiseShaping: number };
}

export interface ReadPacket {
  windowSequence: number;
  windowShape: number;
  maxBand: number;
  /** Blocks per group. */
  groups: number[];
  midSide: number[];
  channels: ReadChannel[];
  bits: number;
}

type Info = Pick<ReadPacket, 'windowSequence' | 'windowShape' | 'maxBand' | 'groups'>;

export class BitReader {
  position = 0;
  constructor(private readonly bytes: Uint8Array) {}

  get(bits: number): number {
    let value = 0;
    for (let i = 0; i < bits; i++, this.position++) {
      const byte = this.bytes[this.position >> 3];
      if (byte === undefined) throw new Error('The packet ends too early.');
      value = value * 2 + ((byte >> (7 - (this.position & 7))) & 1);
    }
    return value;
  }

  word(book: Codebook): number {
    let code = 0;
    for (let length = 1; length <= 19; length++) {
      code = code * 2 + this.get(1);
      const index = book.bits.findIndex((bits, i) => bits === length && book.codes[i] === code);
      if (index >= 0) return index;
    }
    throw new Error('There is no such code word.');
  }
}

export function readPacket(data: Uint8Array, bands: Bands): ReadPacket {
  const input = new BitReader(data);
  const element = input.get(3);
  input.get(4);
  let result: ReadPacket;
  if (element === 0) {
    const channel = readChannel(input, bands, null);
    result = { ...channel.info, midSide: [], channels: [channel], bits: 0 };
  } else if (element === 1) {
    if (input.get(1) !== 1) throw new Error('Separate windows are not expected here.');
    const info = readInfo(input);
    const mask = input.get(2);
    const count = info.maxBand * info.groups.length;
    const midSide = Array.from({ length: count }, () => (mask === 1 ? input.get(1) : mask === 2 ? 1 : 0));
    result = { ...info, midSide, channels: [readChannel(input, bands, info), readChannel(input, bands, info)], bits: 0 };
  } else throw new Error(`Element ${element} is not expected here.`);
  let id = input.get(3);
  while (id === 6) {
    let count = input.get(4);
    if (count === 15) count += input.get(8) - 1;
    for (let i = 0; i < count; i++) input.get(8);
    id = input.get(3);
  }
  if (id !== 7) throw new Error('The end mark is missing.');
  if (Math.ceil(input.position / 8) !== data.length) throw new Error('There are bytes left.');
  result.bits = input.position;
  return result;
}

function readInfo(input: BitReader): Info {
  input.get(1);
  const windowSequence = input.get(2);
  const windowShape = input.get(1);
  if (windowSequence !== 2) {
    const maxBand = input.get(6);
    if (input.get(1)) throw new Error('Prediction is not allowed in AAC-LC.');
    return { windowSequence, windowShape, maxBand, groups: [1] };
  }
  const maxBand = input.get(4);
  const groups = [1];
  for (let i = 0; i < 7; i++) {
    if (input.get(1)) groups[groups.length - 1]!++;
    else groups.push(1);
  }
  return { windowSequence, windowShape, maxBand, groups };
}

function readChannel(input: BitReader, bands: Bands, shared: Info | null): ReadChannel & { info: Info } {
  const globalGain = input.get(8);
  const info = shared ?? readInfo(input);
  const short = info.windowSequence === 2;
  const offsets = short ? bands.short : bands.long;
  const at = [input.position];
  const mark = () => at.push(input.position);

  const books: number[] = [];
  for (let g = 0; g < info.groups.length; g++) {
    for (let band = 0; band < info.maxBand;) {
      const book = input.get(4);
      let run = 0;
      let part: number;
      do run += part = input.get(short ? 3 : 5); while (part === (short ? 7 : 31));
      for (let i = 0; i < run; i++) books.push(book);
      band += run;
      if (band > info.maxBand) throw new Error('A section is too long.');
    }
  }
  mark();
  let last = globalGain;
  const scaleFactors = books.map((book) => {
    if (book === 0) return -1;
    if (book > 11) throw new Error(`Code book ${book} is not expected here.`);
    last += input.word(scaleFactorBook) - 60;
    if (last < 0 || last > 255) throw new Error('A scale factor is out of range.');
    return last;
  });
  mark();
  if (input.get(1)) throw new Error('Pulses are not expected here.');
  if (input.get(1)) skipNoiseShaping(input, short);
  if (input.get(1)) throw new Error('Gain control is not allowed in AAC-LC.');
  mark();
  const values = new Int32Array(1024);
  let line = 0;
  books.forEach((book, i) => {
    const band = i % info.maxBand;
    const count = (offsets[band + 1]! - offsets[band]!) * info.groups[Math.floor(i / info.maxBand)]!;
    readSpectrum(input, book, values, line, line + count);
    line += count;
  });
  mark();
  const [a, b, c, d, e] = at as [number, number, number, number, number];
  return { info, globalGain, books, scaleFactors, values, bits: { sections: b - a, scaleFactors: c - b, noiseShaping: d - c, spectrum: e - d } };
}

function skipNoiseShaping(input: BitReader, short: boolean): void {
  for (let w = 0; w < (short ? 8 : 1); w++) {
    const filters = input.get(short ? 1 : 2);
    if (filters === 0) continue;
    const resolution = input.get(1) + 3;
    for (let f = 0; f < filters; f++) {
      input.get(short ? 4 : 6);
      const order = input.get(short ? 3 : 5);
      if (order === 0) continue;
      input.get(1);
      const bits = resolution - input.get(1);
      for (let i = 0; i < order; i++) input.get(bits);
    }
  }
}

export function readSpectrum(input: BitReader, book: number, values: Int32Array, from: number, to: number): void {
  if (book === 0) return;
  const dimension = book <= 4 ? 4 : 2;
  const signed = book === 1 || book === 2 || book === 5 || book === 6;
  const base = [0, 3, 3, 3, 3, 9, 9, 8, 8, 13, 13, 17][book]!;
  for (let i = from; i < to; i += dimension) {
    let index = input.word(spectrumBooks[book]!);
    for (let j = dimension - 1; j >= 0; j--) {
      values[i + j] = (index % base) - (signed ? (base - 1) / 2 : 0);
      index = Math.floor(index / base);
    }
    if (signed) continue;
    const negative = Array.from({ length: dimension }, (_, j) => values[i + j] !== 0 && input.get(1) === 1);
    for (let j = 0; j < dimension; j++) {
      if (book === 11 && values[i + j] === 16) {
        let more = 4;
        while (input.get(1)) more++;
        values[i + j] = 2 ** more + input.get(more);
      }
      if (negative[j]) values[i + j] = -values[i + j]!;
    }
  }
}
