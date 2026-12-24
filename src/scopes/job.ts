/** One picture's worth of work for the scopes, the same in the worker and in the page. */
import type { PictureSample } from '../core/contracts';
import { type Channel, CHROMA_STEPS, chromaOf, histogram, LEVELS, type Range, rangeOf, vectorscope, waveform } from './measure';

export const SCOPES = ['waveform', 'parade', 'vectorscope', 'histogram'] as const;
export type ScopeKind = (typeof SCOPES)[number];

/** RGBA, not premultiplied, the top row first. */
export interface Trace {
  width: number;
  height: number;
  pixels: Uint8ClampedArray<ArrayBuffer>;
}

/** In pixels of the screen. */
interface Room {
  width: number;
  height: number;
}

/** The room for the trace of each scope that is shown. */
export type ScopeSizes = Partial<Record<ScopeKind, Room>>;

export interface ScopeJob {
  sample: PictureSample;
  sizes: ScopeSizes;
}

export interface Measurement {
  /** The highest level on top; for the vectorscope red differences upwards and blue ones to the right. */
  traces: Partial<Record<ScopeKind, Trace>>;
  histograms: Record<Channel, Uint32Array>;
  ranges: Record<Channel, Range>;
  /** Of the mean colour. Away from 0 there is a colour cast, or simply much of one colour. */
  chroma: { cb: number; cr: number };
}

type Colour = readonly [r: number, g: number, b: number];

const COLOURS: Record<Channel, Colour> = { luma: [214, 226, 220], red: [255, 92, 92], green: [84, 224, 120], blue: [104, 154, 255] };
const PARADE = ['red', 'green', 'blue'] as const;

const emptyTrace = (width: number, height: number): Trace => ({ width, height, pixels: new Uint8ClampedArray(width * height * 4) });

interface Grid {
  counts: Uint32Array;
  width: number;
  height: number;
}

/**
 * Puts together what falls on one pixel of the screen, and turns the rows round: the lowest comes last. Left to the
 * browser, which takes the mean, a thin line would fade as the scope gets smaller.
 */
function fit({ counts, width, height }: Grid, room: Room): Grid {
  const w = Math.max(1, Math.min(width, Math.round(room.width)));
  const h = Math.max(1, Math.min(height, Math.round(room.height)));
  const result = new Uint32Array(w * h);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(((height - 0.5 - y) * h) / height) * w;
    for (let x = 0; x < width; x++) result[row + Math.floor(((x + 0.5) * w) / width)]! += counts[y * width + x]!;
  }
  return { counts: result, width: w, height: h };
}

/** Adds a waveform to a trace, from column `left` on. */
function drawWaveform(trace: Trace, { counts, width, height }: Grid, left: number, [r, g, b]: Colour): void {
  const total = counts.reduce((sum, n) => sum + n, 0);
  counts.forEach((count, i) => {
    if (count === 0) return;
    // 1: as many as when the whole picture were spread evenly.
    const density = (count * width * height) / total;
    trace.pixels.set([r, g, b, 255 * (1 - Math.exp(-0.6 * density))], (Math.floor(i / width) * trace.width + left + (i % width)) * 4);
  });
}

const waveformGrid = (sample: PictureSample, channel: Channel, columns: number, height: number): Grid =>
  fit({ counts: waveform(sample, channel, columns), width: columns, height: LEVELS }, { width: columns, height });

function waveformTrace(sample: PictureSample, room: Room): Trace {
  const grid = waveformGrid(sample, 'luma', Math.max(1, Math.min(sample.width, Math.round(room.width))), room.height);
  const trace = emptyTrace(grid.width, grid.height);
  drawWaveform(trace, grid, 0, COLOURS.luma);
  return trace;
}

function paradeTrace(sample: PictureSample, room: Room): Trace {
  const columns = Math.max(1, Math.min(sample.width, Math.round(room.width / PARADE.length)));
  const grids = PARADE.map((channel) => waveformGrid(sample, channel, columns, room.height));
  const trace = emptyTrace(columns * PARADE.length, grids[0]!.height);
  grids.forEach((grid, i) => drawWaveform(trace, grid, i * columns, COLOURS[PARADE[i]!]));
  return trace;
}

/** How strong a point is above, below and beside itself. One pixel alone, all there is of a plain colour, is hard to see. */
const GLOW = 0.6;

/** Every point in the hue that it stands for. */
function vectorscopeTrace(sample: PictureSample, room: Room): Trace {
  const { counts, width, height } = fit({ counts: vectorscope(sample), width: CHROMA_STEPS, height: CHROMA_STEPS }, room);
  const trace = emptyTrace(width, height);
  const total = sample.width * sample.height;
  const put = (x: number, y: number, strength: number): void => {
    const at = (y * width + x) * 4;
    if (x < 0 || x >= width || y < 0 || y >= height || trace.pixels[at + 3]! >= 255 * strength) return;
    const cb = ((x + 0.5) / width - 0.5) * CHROMA_STEPS;
    const cr = (0.5 - (y + 0.5) / height) * CHROMA_STEPS;
    const luma = 165;
    const [r, b] = [luma + 1.5748 * cr, luma + 1.8556 * cb];
    trace.pixels.set([r, (luma - 0.2126 * r - 0.0722 * b) / 0.7152, b, 255 * strength], at);
  };
  counts.forEach((count, i) => {
    if (count === 0) return;
    const [x, y] = [i % width, Math.floor(i / width)];
    const strength = Math.min(1, Math.sqrt((count * 2000) / total));
    put(x, y, strength);
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) put(x + dx, y + dy, strength * GLOW);
  });
  return trace;
}

const TRACES: Partial<Record<ScopeKind, (sample: PictureSample, room: Room) => Trace>> = {
  waveform: waveformTrace, parade: paradeTrace, vectorscope: vectorscopeTrace,
};

export function runScopeJob({ sample, sizes }: ScopeJob): Measurement {
  const perChannel = <T>(fn: (channel: Channel) => T): Record<Channel, T> =>
    ({ luma: fn('luma'), red: fn('red'), green: fn('green'), blue: fn('blue') });
  const histograms = perChannel((channel) => histogram(sample, channel));
  const ranges = perChannel((channel) => rangeOf(histograms[channel]));
  return {
    traces: Object.fromEntries(SCOPES.flatMap((kind) => {
      const room = sizes[kind];
      const trace = room && TRACES[kind]?.(sample, room);
      return trace ? [[kind, trace]] : [];
    })),
    histograms,
    ranges,
    chroma: chromaOf(ranges.red.mean, ranges.green.mean, ranges.blue.mean),
  };
}
