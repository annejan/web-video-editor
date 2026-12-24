import { describe, expect, it } from 'vitest';
import type { PictureSample } from '../../src/core/contracts';
import { reducedSize } from '../../src/render/probe';
import { runScopeJob, type Trace } from '../../src/scopes/job';
import { CHROMA_STEPS, chromaOf, histogram, LEVELS, lumaOf, rangeOf, vectorscope, waveform } from '../../src/scopes/measure';

type Rgb = [number, number, number];

function picture(width: number, height: number, colour: (x: number, y: number) => Rgb): PictureSample {
  const pixels = new Uint8Array(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels.set(colour(x, y), (y * width + x) * 4);
  return { width, height, pixels };
}

const BARS: Rgb[] = [[191, 191, 191], [191, 191, 0], [0, 191, 191], [0, 191, 0], [191, 0, 191], [191, 0, 0], [0, 0, 191]];
const bars = picture(70, 10, (x) => BARS[Math.floor(x / 10)]!);
const ramp = picture(256, 4, (x) => [x, x, x]);

/** Where the counts are, as [column, level] or [cb, cr]. */
const places = (counts: Uint32Array, columns: number): [number, number][] =>
  [...counts].flatMap((n, i): [number, number][] => (n ? [[i % columns, Math.floor(i / columns)]] : []));

/** The BT.709 formulas as they are in the standard. */
const luma = ([r, g, b]: Rgb): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const chroma = (c: Rgb): [number, number] => [(c[2] - luma(c)) / 1.8556, (c[0] - luma(c)) / 1.5748];

describe('scopes', () => {
  it('has the levels of BT.709, exact for greys', () => {
    for (let v = 0; v < 256; v++) {
      expect(lumaOf(v, v, v)).toBe(v);
      expect(chromaOf(v, v, v)).toEqual({ cb: 0, cr: 0 });
    }
    for (const c of BARS) expect(Math.abs(lumaOf(...c) - luma(c))).toBeLessThanOrEqual(0.51);
  });

  it('shows a ramp as a diagonal in every channel', () => {
    for (const channel of ['luma', 'red', 'green', 'blue'] as const) {
      expect(places(waveform(ramp, channel), 256)).toEqual(Array.from({ length: 256 }, (_, level) => [level, level]));
      expect([...histogram(ramp, channel)]).toEqual(Array(256).fill(4));
    }
    expect(rangeOf(histogram(ramp, 'luma'))).toEqual({ min: 0, max: 255, mean: 127.5 });
    // Fewer columns: two levels in each.
    expect(places(waveform(ramp, 'luma', 128), 128)).toEqual(Array.from({ length: 256 }, (_, level) => [level >> 1, level]));
  });

  it('shows bars at their levels', () => {
    const counts = waveform(bars, 'luma');
    for (const [column, level] of places(counts, 70)) {
      expect(Math.abs(level - luma(BARS[Math.floor(column / 10)]!))).toBeLessThanOrEqual(0.51);
      expect(counts[level * 70 + column]).toBe(10);
    }
    expect(places(waveform(bars, 'red'), 70).map(([, level]) => level).filter((l) => l !== 0 && l !== 191)).toEqual([]);
  });

  it('puts bars on their targets in the vectorscope, and grey in the middle', () => {
    const found = places(vectorscope(bars), CHROMA_STEPS).map(([cb, cr]) => [cb - 128, cr - 128]);
    expect(found).toHaveLength(7);
    for (const bar of BARS) {
      const [cb, cr] = chroma(bar);
      expect(found.some(([x, y]) => Math.abs(x! - cb) <= 0.51 && Math.abs(y! - cr) <= 0.51), `${bar}: ${cb}, ${cr}`).toBe(true);
    }
  });

  it('has room for every colour there is', () => {
    const corners = picture(8, 1, (x) => [x & 1 ? 255 : 0, x & 2 ? 255 : 0, x & 4 ? 255 : 0]);
    expect(vectorscope(corners).reduce((a, b) => a + b, 0)).toBe(8);
    expect(waveform(corners, 'luma')).toHaveLength(8 * LEVELS);
  });

  /** Rows of a trace with something in column x, from the bottom. */
  const lit = ({ width, height, pixels }: Trace, x: number, above = 0): number[] =>
    Array.from({ length: height }, (_, i) => i).filter((i) => pixels[((height - 1 - i) * width + x) * 4 + 3]! > above);

  it('draws a single colour as one full line, at any size', () => {
    const plain = picture(480, 270, () => [30, 200, 90]);
    for (const height of [256, 400, 100]) {
      const { traces, ranges, chroma: mean } = runScopeJob({ sample: plain, sizes: { waveform: { width: 300, height }, parade: { width: 300, height }, vectorscope: { width: height, height } } });
      const rows = Math.min(256, height);
      const row = (level: number) => rows - 1 - Math.floor(((255.5 - level) * rows) / 256);
      const trace = traces.waveform!;
      expect([trace.width, trace.height]).toEqual([300, rows]);
      expect(lit(trace, 7)).toEqual([row(lumaOf(30, 200, 90))]);
      expect(trace.pixels[((rows - 1 - row(156)) * 300 + 7) * 4 + 3]).toBe(255);
      expect([20, 120, 220].map((x) => lit(traces.parade!, x))).toEqual([[row(30)], [row(200)], [row(90)]]);
      expect(ranges.luma).toEqual({ min: 156, max: 156, mean: 156 });
      const [cb, cr] = chroma([30, 200, 90]);
      expect([mean.cb, mean.cr].map((v) => v.toFixed(1))).toEqual([cb, cr].map((v) => v.toFixed(1)));
      const scope = traces.vectorscope!;
      const points = Array.from({ length: scope.width }, (_, x) => lit(scope, x, 254).map((y) => [x, y])).flat();
      expect(points).toHaveLength(1);
      const size = scope.width / CHROMA_STEPS;
      // Half a step from rounding, and half a pixel.
      const near = 0.5 + 0.5 / size + 1e-9;
      expect(Math.abs((points[0]![0]! + 0.5) / size - 128.5 - cb)).toBeLessThanOrEqual(near);
      expect(Math.abs((points[0]![1]! + 0.5) / size - 128.5 - cr)).toBeLessThanOrEqual(near);
    }
  });

  it('measures on a grid that keeps the shape of the picture', () => {
    expect(reducedSize({ width: 1920, height: 1080 })).toEqual({ width: 480, height: 270 });
    expect(reducedSize({ width: 320, height: 180 })).toEqual({ width: 320, height: 180 });
    expect(reducedSize({ width: 1080, height: 1920 })).toEqual({ width: 270, height: 480 });
    expect(reducedSize({ width: 16384, height: 2 })).toEqual({ width: 480, height: 1 });
  });
});
