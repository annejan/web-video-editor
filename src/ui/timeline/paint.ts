import { evalAnimated } from '../../core/evaluate';
import { media } from '../../media';
import type { Asset, MediaClip } from '../../core/types';
import { thumbnailFor } from './thumbs';
import type { Painter } from './thumbs';
import { peakReader } from './waveform';

export interface PaintArea {
  /** CSS pixels. */
  width: number;
  height: number;
  /** From the start of the clip to the left edge of the canvas, CSS pixels. */
  offset: number;
  /** Pixels per frame. */
  zoom: number;
  /** Frames per second. */
  fps: number;
}

const THUMB_HEIGHTS = [72, 144, 288];
const FALLBACK_RATIO = 16 / 9;

/**
 * Pictures side by side. Their grid is fixed to the source, not to the clip, so that trimming the start uncovers
 * pictures instead of shifting them all. Times are powers of two of a second, which makes zooming reuse them.
 */
export function paintThumbnails(ctx: CanvasRenderingContext2D, painter: Painter, clip: MediaClip, asset: Asset, area: PaintArea): void {
  const { width, height, offset, zoom, fps } = area;
  const ratio = asset.video && asset.video.height > 0 ? asset.video.width / asset.video.height : FALLBACK_RATIO;
  const tile = Math.max(8, Math.round(height * ratio));
  const wanted = height * devicePixelRatio;
  const thumbHeight = THUMB_HEIGHTS.find((h) => h >= wanted * 0.8) ?? THUMB_HEIGHTS.at(-1)!;
  const still = clip.frozen || asset.kind === 'image' || asset.duration <= 0;
  const secondsPerPixel = clip.speed / (zoom * fps);
  // Pixel of the clip's start on a line that begins at the start of the source; backwards the line runs to the left.
  const base = still ? 0 : (clip.reversed ? -clip.sourceIn : clip.sourceIn) / secondsPerPixel;
  const step = still ? 0 : 2 ** (Math.floor(Math.log2(tile * secondsPerPixel)) - 2);
  const timeAt = clip.reversed ? timeBackwards : timeForwards;

  for (let i = Math.floor((base + offset) / tile); i * tile < base + offset + width; i++) {
    const x = Math.round(i * tile - base - offset);
    const time = still ? clip.frozen ? clip.sourceIn : 0 : timeAt(clip, asset, Math.abs(i * tile * secondsPerPixel), step);
    const picture = thumbnailFor(painter, asset.id, time, step, thumbHeight);
    if (!picture) continue;
    ctx.drawImage(picture, x, 0, tile, height);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.fillRect(x + tile - 1, 0, 1, height);
  }
}

/** A picture cut off by the clip's start shows a frame that is really in the clip, not one from before the cut. */
const FINE = 1 / 8;

function timeForwards(clip: MediaClip, asset: Asset, source: number, step: number): number {
  const at = Math.min(source, Math.max(0, asset.duration - 0.001));
  const fine = Math.min(step, FINE);
  return at < clip.sourceIn ? Math.ceil(clip.sourceIn / fine) * fine : Math.floor(at / step) * step;
}

function timeBackwards(clip: MediaClip, asset: Asset, source: number, step: number): number {
  const end = Math.max(0, Math.min(clip.sourceIn, asset.duration) - 0.001);
  return source > end ? Math.floor(end / Math.min(step, FINE)) * Math.min(step, FINE) : Math.floor(source / step) * step;
}

/** The pictures hide the edge of the clip, and a cut in the middle of a shot would not show. */
export function paintEdges(ctx: CanvasRenderingContext2D, clip: MediaClip, { width, height, offset, zoom }: PaintArea): void {
  ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
  if (offset === 0) ctx.fillRect(0, 0, 1, height);
  if (offset + width >= Math.floor(clip.duration * zoom)) ctx.fillRect(width - 1, 0, 1, height);
}

/** Returns false while the analysis is still running. */
export function paintWaveform(ctx: CanvasRenderingContext2D, clip: MediaClip, asset: Asset, area: PaintArea): boolean {
  const { width, height, offset, zoom, fps } = area;
  const middle = height / 2;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
  ctx.fillRect(0, Math.round(middle), width, 1);
  const wave = media.waveform(asset.id);
  const { volume } = clip;
  const steady = volume.keyframes.length === 0;
  const gainAt = (x: number) => (steady ? volume.value : evalAnimated(volume, (offset + x) / zoom));

  if (wave) {
    const peak = peakReader(wave);
    const secondsPerPixel = clip.speed / (zoom * fps);
    const direction = clip.reversed ? -secondsPerPixel : secondsPerPixel;
    const start = clip.sourceIn + offset * direction;
    // Less than one peak per pixel: wider bars cost less and look the same.
    const barWidth = Math.max(1, Math.min(4, Math.floor(1 / (secondsPerPixel * wave.rate))));
    ctx.fillStyle = 'rgba(255, 255, 255, 0.62)';
    ctx.beginPath();
    for (let x = 0; x < width; x += barWidth) {
      const from = start + x * direction;
      const to = from + barWidth * direction;
      const level = Math.min(1, peak(Math.min(from, to), Math.max(from, to)) * gainAt(x));
      // Speech is mostly well below full scale; raised a little so that it does not look like silence.
      const bar = level ** 0.75 * (middle - 1);
      if (bar > 0.3) ctx.rect(x, middle - bar, barWidth, bar * 2);
    }
    ctx.fill();
  }

  if (!steady || volume.value !== 1) paintVolume(ctx, width, height, gainAt, steady);
  return wave?.done === true;
}

/** Gain from 0 at the bottom to 2 at the top; louder is drawn at the top. */
function paintVolume(ctx: CanvasRenderingContext2D, width: number, height: number, gainAt: (x: number) => number, steady: boolean): void {
  const y = (x: number) => 1 + (1 - Math.min(2, Math.max(0, gainAt(x))) / 2) * (height - 2);
  ctx.strokeStyle = 'rgba(255, 220, 120, 0.95)';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(0, y(0));
  if (!steady) for (let x = 2; x < width; x += 2) ctx.lineTo(x, y(x));
  ctx.lineTo(width, y(width));
  ctx.stroke();
}
