import { describe, expect, it } from 'vitest';
import { BitWriter } from '../../src/export/aac/bit-writer';
import { writeSpectrum } from '../../src/export/aac/bitstream';
import { blockType, groupBlocks, LONG_BLOCK, SHORT_BLOCKS, START_BLOCK, STOP_BLOCK } from '../../src/export/aac/blocks';
import { makeCodebook, scaleFactorBook, spectrumBooks } from '../../src/export/aac/codebooks';
import { longLayout, shortLayout } from '../../src/export/aac/layout';
import { kbdSlope, Mdct } from '../../src/export/aac/mdct';
import { BOOKS, IMPOSSIBLE, Quantiser } from '../../src/export/aac/quantiser';
import { RateControl } from '../../src/export/aac/rate-control';
import { audioSpecificConfig, bandsOf, SAMPLE_RATES } from '../../src/export/aac/tables';
import { inverse } from './aac-decoder';
import { BitReader, readSpectrum } from './aac-reader';

describe('the tables of the standard', () => {
  it('have code books that are complete: no word begins with another, and none is missing', () => {
    expect(spectrumBooks.map((b) => b.codes.length)).toEqual([1, 81, 81, 81, 81, 81, 81, 64, 64, 169, 169, 289]);
    expect(spectrumBooks.map((b) => Math.max(...b.bits))).toEqual([0, 11, 9, 16, 12, 13, 11, 12, 10, 15, 12, 12]);
    expect(scaleFactorBook.codes.length).toBe(121);
    for (const { codes, bits } of [scaleFactorBook, ...spectrumBooks.slice(1)]) {
      expect(bits.reduce((sum, n) => sum + 2 ** -n, 0)).toBe(1);
      const words = [...codes].map((code, i) => code.toString(2).padStart(bits[i]!, '0')).sort();
      expect(words.every((word, i) => i === 0 || !word.startsWith(words[i - 1]!))).toBe(true);
    }
    expect(() => makeCodebook([0, 2, 7])).toThrow();
  });

  it('give no difference between scale factors one bit, and small ones the shortest words', () => {
    expect(scaleFactorBook.bits[60]).toBe(1);
    expect([59, 61, 58, 62].map((i) => scaleFactorBook.bits[i])).toEqual([3, 4, 4, 4]);
  });

  it('divide all lines into bands of whole code words', () => {
    const counts = SAMPLE_RATES.map((rate) => [bandsOf(rate).long.length - 1, bandsOf(rate).short.length - 1]);
    expect(counts).toEqual([
      [41, 12], [41, 12], [47, 12], [49, 14], [49, 14], [51, 14], [47, 15], [47, 15], [43, 15], [43, 15], [43, 15], [40, 15],
    ]);
    for (const rate of SAMPLE_RATES) {
      for (const [bands, end] of [[bandsOf(rate).long, 1024], [bandsOf(rate).short, 128]] as const) {
        expect([bands[0], bands.at(-1)]).toEqual([0, end]);
        for (let i = 1; i < bands.length; i++) expect([bands[i]! > bands[i - 1]!, bands[i]! % 4]).toEqual([true, 0]);
      }
    }
    expect(() => bandsOf(47000)).toThrow();
  });

  it('describe the stream in two bytes', () => {
    expect([...audioSpecificConfig(48000, 2)]).toEqual([0x11, 0x90]);
    expect([...audioSpecificConfig(44100, 2)]).toEqual([0x12, 0x10]);
    expect([...audioSpecificConfig(44100, 1)]).toEqual([0x12, 0x08]);
  });
});

describe('the bit writer', () => {
  it('puts the first bit in front and fills up the last byte', () => {
    const out = new BitWriter(8);
    out.put(0b101, 3);
    out.put(0x7ffff, 19);
    out.put(0, 1);
    out.put(1, 1);
    out.put(1, 2);
    expect(out.length).toBe(26);
    expect([...out.finish()]).toEqual([0b10111111, 0xff, 0b11111101, 0b01000000]);
    expect(out.length).toBe(0);
    out.put(0xabcdef, 24);
    expect([...out.finish()]).toEqual([0xab, 0xcd, 0xef]);
  });

  it('refuses to lose data', () => {
    const out = new BitWriter(1);
    out.put(0xffff, 16);
    expect(() => out.finish()).toThrow();
  });
});

describe('the transform', () => {
  const noise = (length: number) => Float64Array.from({ length }, (_, i) => Math.sin(i * i * 0.7 + i));

  it.each([128, 1024])('of %i lines follows its definition', (size) => {
    const input = noise(2 * size);
    const out = new Float64Array(size);
    new Mdct(size).transform(input, out);
    for (const k of [0, 1, 2, 77, size / 2, size - 1]) {
      let sum = 0;
      for (let n = 0; n < 2 * size; n++) sum += 2 * input[n]! * Math.cos((Math.PI / size) * (n + 0.5 + size / 2) * (k + 0.5));
      expect(out[k]).toBeCloseTo(sum, 7);
    }
  });

  it.each([[128, 6], [1024, 4]])('of %i lines gives back the samples when blocks overlap', (size, alpha) => {
    const slope = kbdSlope(size, alpha);
    const input = noise(4 * size);
    const back = new Float64Array(4 * size);
    const mdct = new Mdct(size);
    const window = (i: number) => (i < size ? slope[i]! : slope[2 * size - 1 - i]!);
    for (let block = 0; block < 3; block++) {
      const spectrum = new Float64Array(size);
      mdct.transform(input.slice(block * size, (block + 2) * size).map((x, i) => x * window(i)), spectrum);
      inverse(spectrum).forEach((x, i) => { back[block * size + i]! += x * window(i); });
    }
    for (let i = size; i < 3 * size; i++) expect(Math.abs(back[i]! - input[i]!)).toBeLessThan(1e-10);
  });

  it('has slopes that add up to the same power everywhere', () => {
    for (const slope of [kbdSlope(1024, 4), kbdSlope(128, 6)]) {
      slope.forEach((x, i) => expect(x * x + slope[slope.length - 1 - i]! ** 2).toBeCloseTo(1, 12));
    }
  });
});

describe('the quantiser', () => {
  it('counts exactly the bits that are then written, with every code book', () => {
    const quantiser = new Quantiser();
    const layout = longLayout(bandsOf(48000).long);
    const spectrum = Float64Array.from({ length: 1024 }, (_, i) => Math.sin(i * 12.9898) ** 5 * 10 ** (1 + (i % 97) / 20));
    quantiser.load(spectrum, layout);
    const values = new Int32Array(1024);
    const used = new Set<number>();
    for (let s = 60; s < 180; s += 3) {
      for (let b = 0; b < layout.bandCount; b++) {
        if (s < quantiser.lowest[b]!) continue;
        const [from, to] = [layout.starts[b]!, layout.starts[b + 1]!];
        const place = quantiser.lookAtBooks(b, s);
        quantiser.quantise(b, s, values);
        for (let book = 1; book < BOOKS; book++) {
          const bits = quantiser.bits[place * BOOKS + book]!;
          if (bits === IMPOSSIBLE) continue;
          used.add(book);
          const out = new BitWriter(4096);
          writeSpectrum(out, book, values, from, to);
          expect(out.length).toBe(bits);
          const back = new Int32Array(1024);
          readSpectrum(new BitReader(out.finish()), book, back, from, to);
          expect(back.subarray(from, to)).toEqual(values.subarray(from, to));
        }
      }
    }
    expect(used.size).toBe(11);
  });

  it('never makes a value larger than the stream can hold', () => {
    const quantiser = new Quantiser();
    const layout = longLayout(bandsOf(48000).long);
    quantiser.load(new Float64Array(1024).fill(32768 * 2048 * 16), layout);
    const values = new Int32Array(1024);
    for (let b = 0; b < layout.bandCount; b++) quantiser.quantise(b, quantiser.lowest[b]!, values);
    expect(Math.max(...values)).toBeLessThanOrEqual(8191);
    expect(Math.min(...values)).toBeGreaterThan(6500);
  });
});

describe('short blocks', () => {
  it('are announced and followed by windows that fit', () => {
    expect(blockType(false, false, false)).toBe(LONG_BLOCK);
    expect(blockType(false, false, true)).toBe(START_BLOCK);
    expect(blockType(false, true, false)).toBe(SHORT_BLOCKS);
    expect(blockType(true, false, false)).toBe(STOP_BLOCK);
    expect(blockType(true, false, true)).toBe(SHORT_BLOCKS);
  });

  it('are grouped so that an attack stands apart from what comes before it', () => {
    for (let attack = -1; attack < 8; attack++) {
      const groups = groupBlocks(attack);
      expect(groups.reduce((a, b) => a + b)).toBe(8);
      const starts = groups.map((_, i) => groups.slice(0, i).reduce((a, b) => a + b, 0));
      if (attack >= 0) expect(starts).toContain(attack);
      const layout = shortLayout(bandsOf(48000).short, groups);
      expect([...layout.order!].sort((a, b) => a - b)).toEqual(Array.from({ length: 1024 }, (_, i) => i));
    }
  });
});

describe('rate control', () => {
  /** A packet whose bits fall by a tenth of `demand` for every step of coarseness. */
  const packet = (demand: number) => (coarseness: number) => Math.max(60, Math.round(demand * (1 - coarseness / 10)));

  it('keeps to the bitrate and to the size of the buffer, whatever comes', () => {
    const rate = new RateControl(128_000, 48000, 2);
    const mean = (128_000 * 1024) / 48000;
    const demands = Array.from({ length: 3000 }, (_, i) => (i % 40 === 0 ? 30_000 : i % 700 < 60 ? 0 : 2000 + 1500 * Math.sin(i / 30)));
    let total = 0;
    demands.forEach((demand, i) => {
      let bits = 0;
      const plan = packet(demand);
      rate.fit((coarseness) => (bits = plan(coarseness)));
      expect(bits).toBeLessThanOrEqual(12288);
      total += Math.ceil(bits / 8) * 8;
      expect(total).toBeLessThanOrEqual((i + 1) * mean + 12288 - mean);
    });
  });

  it('spends what was asked for when there is something to spend it on', () => {
    const rate = new RateControl(192_000, 44100, 2);
    let total = 0;
    for (let i = 0; i < 1000; i++) {
      let bits = 0;
      const plan = packet(3000 + 1000 * Math.sin(i / 7));
      rate.fit((coarseness) => (bits = plan(coarseness)));
      total += bits;
    }
    expect(total / 1000 / ((192_000 * 1024) / 44100)).toBeGreaterThan(0.99);
    expect(total / 1000 / ((192_000 * 1024) / 44100)).toBeLessThan(1.005);
  });
});
