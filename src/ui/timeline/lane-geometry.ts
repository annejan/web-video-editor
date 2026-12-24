import type { Asset, Clip, Id } from '../../core/types';
import type { ViewWindow } from './view';

/** A narrower clip gets no element of its own: it is only drawn, and found by its position. */
const PLAIN = 5;
const WITH_PICTURE = 16;

/** A clip, or a subtitle. */
interface Span {
  start: number;
  duration: number;
}

/** Where a clip is drawn, in whole timeline pixels. */
export interface Drawn<S extends Span> {
  clip: S;
  start: number;
  end: number;
  /** The part near the view. */
  left: number;
  right: number;
}

export type DrawnClip = Drawn<Clip>;

/** Index of the first clip that ends after `frame`; clips are sorted and do not overlap. */
export function firstAfter(clips: readonly Span[], frame: number): number {
  let lo = 0;
  let hi = clips.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const clip = clips[mid]!;
    if (clip.start + clip.duration > frame) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Only the part near the view counts: a long clip zoomed in would be wider than browsers allow. */
export function drawnClip<S extends Span>(clip: S, { zoom, from, to }: ViewWindow): Drawn<S> {
  const start = Math.round(clip.start * zoom);
  const end = Math.max(start + 1, Math.round((clip.start + clip.duration) * zoom));
  const left = Math.min(Math.max(start, from), Math.max(from, to - 1));
  return { clip, start, end, left, right: Math.max(left + 1, Math.min(end, to)) };
}

export function drawnClips<S extends Span>(clips: readonly S[], window: ViewWindow): Drawn<S>[] {
  const drawn: Drawn<S>[] = [];
  for (let i = firstAfter(clips, window.from / window.zoom); i < clips.length; i++) {
    const clip = clips[i]!;
    if (clip.start * window.zoom >= window.to) break;
    drawn.push(drawnClip(clip, window));
  }
  return drawn;
}

export const isPlain = (d: Pick<DrawnClip, 'start' | 'end'>): boolean => d.end - d.start < PLAIN;

/** Whether pictures or a waveform are drawn in the clip. */
export const showsMedia = ({ clip, start, end }: DrawnClip, assets: Record<Id, Asset>, offline: ReadonlySet<Id>): boolean =>
  clip.kind === 'media' && end - start >= WITH_PICTURE && assets[clip.assetId] !== undefined && !offline.has(clip.assetId);

/** The clip drawn at a timeline pixel. Where several share it, the one that is really there, else the first. */
export function clipAtPixel<S extends Span>(clips: readonly S[], pixel: number, zoom: number): S | null {
  const frame = pixel / zoom;
  let found: S | null = null;
  for (let i = firstAfter(clips, (pixel - 1) / zoom - 1); i < clips.length; i++) {
    const clip = clips[i]!;
    const start = Math.round(clip.start * zoom);
    if (start > pixel) break;
    if (pixel >= Math.max(start + 1, Math.round((clip.start + clip.duration) * zoom))) continue;
    if (frame >= clip.start && frame < clip.start + clip.duration) return clip;
    found ??= clip;
  }
  return found;
}
