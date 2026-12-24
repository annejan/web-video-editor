/** Paints a scope: the trace, and the scale that goes with it. */
import { chromaOf, LEVELS, type Measurement, type ScopeKind, type Trace } from '../../scopes';

type Context = CanvasRenderingContext2D;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const LINE = 'rgb(163 168 184 / 0.28)';
const LABEL = '#a3a8b8';
const TICKS = [0, 64, 128, 192, 255];
const FONT = '10px system-ui, sans-serif';
/** Where faces lie, light and dark ones alike: degrees from the axis of blue differences. */
const SKIN_ANGLE = 123;
/** The six colours of a test card, at the usual three quarters of full strength. */
const TARGETS = [
  ['R', 1, 0, 0], ['Yl', 1, 1, 0], ['G', 0, 1, 0], ['Cy', 0, 1, 1], ['B', 0, 0, 1], ['Mg', 1, 0, 1],
] as const;
/** Half a side of a target, in steps of colour difference. */
const TARGET_SIZE = 5;

let scratch: HTMLCanvasElement | null = null;

function drawTrace(g: Context, trace: Trace, box: Box): void {
  scratch ??= document.createElement('canvas');
  if (scratch.width !== trace.width || scratch.height !== trace.height) Object.assign(scratch, { width: trace.width, height: trace.height });
  scratch.getContext('2d', { willReadFrequently: true })?.putImageData(new ImageData(trace.pixels, trace.width, trace.height), 0, 0);
  // Never made smaller here. A line of one pixel stays as bright as it is.
  g.imageSmoothingEnabled = false;
  g.drawImage(scratch, box.x, box.y, box.width, box.height);
}

const line = (g: Context, x1: number, y1: number, x2: number, y2: number): void => {
  g.beginPath();
  g.moveTo(x1, y1);
  g.lineTo(x2, y2);
  g.stroke();
};

/** The middle of a level's row or column. */
const share = (level: number): number => (level + 0.5) / LEVELS;

function drawWaveform(g: Context, box: Box, trace: Trace | undefined, parts: number): void {
  if (trace) drawTrace(g, trace, box);
  g.textAlign = 'right';
  g.textBaseline = 'middle';
  for (const level of TICKS) {
    const y = box.y + box.height * (1 - share(level));
    line(g, box.x, y, box.x + box.width, y);
    g.fillText(String(level), box.x - 5, y);
  }
  for (let i = 1; i < parts; i++) line(g, box.x + (box.width * i) / parts, box.y, box.x + (box.width * i) / parts, box.y + box.height);
}

/** The box is a square. */
function drawVectorscope(g: Context, box: Box, trace: Trace | undefined): void {
  const side = box.width;
  if (trace) drawTrace(g, trace, box);
  const step = side / 257;
  const at = (cb: number, cr: number): [number, number] => [box.x + side / 2 + cb * step, box.y + side / 2 - cr * step];
  const [x, y] = at(0, 0);
  g.beginPath();
  g.arc(x, y, side / 2 - 0.5, 0, 2 * Math.PI);
  g.stroke();
  line(g, box.x, y, box.x + side, y);
  line(g, x, box.y, x, box.y + side);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.strokeStyle = LABEL;
  for (const [name, r, green, b] of TARGETS) {
    const { cb, cr } = chromaOf(191.25 * r, 191.25 * green, 191.25 * b);
    const [tx, ty] = at(cb, cr);
    const half = TARGET_SIZE * step;
    g.strokeRect(tx - half, ty - half, 2 * half, 2 * half);
    // On the side of the middle, where there is always room for it.
    const inwards = 1 - 15 / (Math.hypot(cb, cr) * step);
    if (inwards > 0.3) g.fillText(name, ...at(cb * inwards, cr * inwards));
  }
  g.strokeStyle = '#f2c063';
  const angle = (SKIN_ANGLE * Math.PI) / 180;
  line(g, x, y, ...at(126 * Math.cos(angle), 126 * Math.sin(angle)));
}

const CHANNELS = [['red', '#ff5c5c'], ['green', '#54e078'], ['blue', '#689aff']] as const;

function drawHistogram(g: Context, box: Box, histograms: Measurement['histograms'] | undefined): void {
  if (histograms) {
    // Black borders and blown highlights would press everything else flat, so the first and the last level do not count.
    const inner = Object.values(histograms).map((counts) => Math.max(...counts.subarray(1, LEVELS - 1)));
    const highest = Math.max(...inner) || Math.max(...Object.values(histograms).map((counts) => Math.max(...counts)));
    const path = (counts: Uint32Array): void => {
      g.beginPath();
      g.moveTo(box.x, box.y + box.height);
      counts.forEach((n, level) => {
        const top = box.y + box.height * (1 - Math.min(1, n / highest));
        g.lineTo(box.x + (box.width * level) / LEVELS, top);
        g.lineTo(box.x + (box.width * (level + 1)) / LEVELS, top);
      });
      g.lineTo(box.x + box.width, box.y + box.height);
    };
    g.save();
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = 0.6;
    for (const [channel, colour] of CHANNELS) {
      path(histograms[channel]);
      g.fillStyle = colour;
      g.fill();
    }
    g.restore();
    g.save();
    g.strokeStyle = '#f1f2f6';
    path(histograms.luma);
    g.stroke();
    g.restore();
  }
  g.textBaseline = 'top';
  for (const level of TICKS) {
    const x = box.x + box.width * share(level);
    line(g, x, box.y, x, box.y + box.height);
    g.textAlign = level === 0 ? 'left' : level === 255 ? 'right' : 'center';
    g.fillText(String(level), x, box.y + box.height + 3);
  }
}

const MARGINS: Record<ScopeKind, { left: number; right: number; top: number; bottom: number }> = {
  waveform: { left: 26, right: 2, top: 6, bottom: 6 },
  parade: { left: 26, right: 2, top: 6, bottom: 6 },
  vectorscope: { left: 4, right: 4, top: 4, bottom: 4 },
  histogram: { left: 4, right: 4, top: 4, bottom: 17 },
};

const pixelRatio = (): number => window.devicePixelRatio || 1;

/** Where the trace goes in a scope of this size, all in CSS pixels. */
function traceBox(kind: ScopeKind, width: number, height: number): Box {
  const { left, right, top, bottom } = MARGINS[kind];
  let box = { x: left, y: top, width: width - left - right, height: height - top - bottom };
  if (kind === 'vectorscope') {
    const side = Math.min(box.width, box.height);
    box = { x: box.x + (box.width - side) / 2, y: box.y + (box.height - side) / 2, width: side, height: side };
  }
  // Whole pixels of the screen, so that those of the trace fall on them.
  const scale = pixelRatio();
  const snap = (v: number) => Math.round(v * scale) / scale;
  return { x: snap(box.x), y: snap(box.y), width: Math.max(1, snap(box.width)), height: Math.max(1, snap(box.height)) };
}

/** The pixels of the screen that the trace has. */
export function traceRoom(kind: ScopeKind, width: number, height: number): { width: number; height: number } {
  const box = traceBox(kind, width, height);
  return { width: box.width * pixelRatio(), height: box.height * pixelRatio() };
}

/** `width` and `height` in CSS pixels. */
export function drawScope(canvas: HTMLCanvasElement, kind: ScopeKind, result: Measurement | null, width: number, height: number): void {
  const g = canvas.getContext('2d');
  if (!g || width < 1 || height < 1) return;
  const scale = pixelRatio();
  const size = { width: Math.round(width * scale), height: Math.round(height * scale) };
  if (canvas.width !== size.width || canvas.height !== size.height) Object.assign(canvas, size);
  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.clearRect(0, 0, width, height);
  Object.assign(g, { font: FONT, fillStyle: LABEL, strokeStyle: LINE, lineWidth: 1 });
  const box = traceBox(kind, width, height);
  if (kind === 'waveform') drawWaveform(g, box, result?.traces.waveform, 1);
  else if (kind === 'parade') drawWaveform(g, box, result?.traces.parade, 3);
  else if (kind === 'vectorscope') drawVectorscope(g, box, result?.traces.vectorscope);
  else drawHistogram(g, box, result?.histograms);
}
