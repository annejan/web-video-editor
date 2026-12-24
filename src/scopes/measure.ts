/** The arithmetic of the scopes: counts how often each level or hue occurs in a picture. Levels are 0..255, as shown on the screen. */
import type { PictureSample } from '../core/contracts';

export const LEVELS = 256;
/** Steps of colour difference either way: -128 to 128, with grey exactly in the middle. */
export const CHROMA_STEPS = 257;

export type Channel = 'luma' | 'red' | 'green' | 'blue';

/** BT.709, in 65536ths. They add up to one, so white comes out as 255. */
const [WR, WG, WB] = [13933, 46871, 4732];

export const lumaOf = (r: number, g: number, b: number): number => (r * WR + g * WG + b * WB + 32768) >> 16;

/** Not rounded: a grey has exactly its own level, so that its colour differences are exactly 0. */
const exactLuma = (r: number, g: number, b: number): number => (r * WR + g * WG + b * WB) / 65536;
const blueDifference = (b: number, y: number): number => (b - y) / 1.8556;
const redDifference = (r: number, y: number): number => (r - y) / 1.5748;

/** Colour differences in steps of 1/255; a pure colour reaches ±127.5. */
export function chromaOf(r: number, g: number, b: number): { cb: number; cr: number } {
  const y = exactLuma(r, g, b);
  return { cb: blueDifference(b, y), cr: redDifference(r, y) };
}

const OFFSETS: Record<Exclude<Channel, 'luma'>, number> = { red: 0, green: 1, blue: 2 };

/** Level of every pixel in one channel. */
function levelsOf({ pixels }: PictureSample, channel: Channel): Uint8Array {
  const levels = new Uint8Array(pixels.length / 4);
  if (channel === 'luma') {
    for (let i = 0, o = 0; i < levels.length; i++, o += 4) levels[i] = lumaOf(pixels[o]!, pixels[o + 1]!, pixels[o + 2]!);
  } else {
    for (let i = 0, o = OFFSETS[channel]; i < levels.length; i++, o += 4) levels[i] = pixels[o]!;
  }
  return levels;
}

/** Pixels per column and level: `counts[level * columns + column]`. The columns divide the width of the picture. */
export function waveform(sample: PictureSample, channel: Channel, columns = sample.width): Uint32Array {
  const { width } = sample;
  const counts = new Uint32Array(columns * LEVELS);
  const column = Uint16Array.from({ length: width }, (_, x) => Math.floor(((x + 0.5) * columns) / width));
  levelsOf(sample, channel).forEach((level, i) => { counts[level * columns + column[i % width]!]!++; });
  return counts;
}

/** Pixels per colour difference: `counts[(cr + 128) * CHROMA_STEPS + cb + 128]`. */
export function vectorscope({ pixels }: PictureSample): Uint32Array {
  const counts = new Uint32Array(CHROMA_STEPS * CHROMA_STEPS);
  for (let o = 0; o < pixels.length; o += 4) {
    const [r, g, b] = [pixels[o]!, pixels[o + 1]!, pixels[o + 2]!];
    const y = exactLuma(r, g, b);
    counts[(Math.round(redDifference(r, y)) + 128) * CHROMA_STEPS + Math.round(blueDifference(b, y)) + 128]!++;
  }
  return counts;
}

/** Pixels per level. */
export function histogram(sample: PictureSample, channel: Channel): Uint32Array {
  const counts = new Uint32Array(LEVELS);
  levelsOf(sample, channel).forEach((level) => { counts[level]!++; });
  return counts;
}

export interface Range {
  min: number;
  max: number;
  mean: number;
}

/** What a histogram says in three numbers. */
export function rangeOf(counts: Uint32Array): Range {
  let total = 0;
  let sum = 0;
  counts.forEach((n, level) => { total += n; sum += n * level; });
  return { min: Math.max(0, counts.findIndex((n) => n > 0)), max: Math.max(0, counts.findLastIndex((n) => n > 0)), mean: total ? sum / total : 0 };
}
