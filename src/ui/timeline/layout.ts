import type { Id, Track, TrackKind } from '../../core/types';
import { Value } from './value';

export const RULER_HEIGHT = 38;
export const MIN_TRACK_HEIGHT = 28;
export const MAX_TRACK_HEIGHT = 260;
/** Space between the video and the audio tracks. */
export const DIVIDER = 8;

const DEFAULT_HEIGHT: Record<TrackKind, number> = { video: 62, audio: 54 };
const STORAGE_KEY = 'vidr.timeline.track-heights';
const REMEMBERED = 300;

export type Heights = Readonly<Record<Id, number>>;

function readHeights(): Heights {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (typeof raw !== 'object' || raw === null) return {};
    return Object.fromEntries(Object.entries(raw).filter((e): e is [string, number] => Number.isFinite(e[1])));
  } catch {
    return {};
  }
}

/** How tall tracks are is a matter of this browser, not of the project, so it stays out of the document. */
export const trackHeights = new Value<Heights>(readHeights());

export function heightOf(heights: Heights, track: Track): number {
  return heights[track.id] ?? DEFAULT_HEIGHT[track.kind];
}

export function setTrackHeights(ids: readonly Id[], height: number | null): void {
  const next: Record<Id, number> = { ...trackHeights.get() };
  for (const id of ids) {
    // Deleted first so that the newest entries are last, and the oldest are the ones forgotten.
    delete next[id];
    if (height !== null) next[id] = Math.round(Math.min(MAX_TRACK_HEIGHT, Math.max(MIN_TRACK_HEIGHT, height)));
  }
  trackHeights.set(next);
}

export function saveTrackHeights(): void {
  try {
    const entries = Object.entries(trackHeights.get()).slice(-REMEMBERED);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Storage may be full or switched off; the heights then last until the page closes.
  }
}

export interface TrackLayout {
  tops: number[];
  heights: number[];
  total: number;
  /** Top of the division between video and audio; null when there is only one kind. */
  divider: number | null;
}

export function layoutTracks(tracks: readonly Track[], heights: Heights): TrackLayout {
  const layout: TrackLayout = { tops: [], heights: [], total: 0, divider: null };
  let y = 0;
  tracks.forEach((track, i) => {
    if (i > 0 && track.kind !== tracks[i - 1]!.kind) {
      layout.divider = y;
      y += DIVIDER;
    }
    const h = heightOf(heights, track);
    layout.tops.push(y);
    layout.heights.push(h);
    y += h;
  });
  layout.total = y;
  return layout;
}

/** Index of the track at a height in the track area, or null beside the tracks. */
export function trackIndexAt(layout: TrackLayout, y: number): number | null {
  for (let i = 0; i < layout.tops.length; i++) {
    const top = layout.tops[i]!;
    if (y >= top && y < top + layout.heights[i]!) return i;
  }
  return null;
}

/** Like trackIndexAt, but takes the closest one. */
export function nearestTrackIndex(layout: TrackLayout, y: number): number {
  let best = 0;
  let distance = Infinity;
  for (let i = 0; i < layout.tops.length; i++) {
    const top = layout.tops[i]!;
    const d = Math.max(top - y, y - (top + layout.heights[i]!), 0);
    if (d < distance) {
      distance = d;
      best = i;
    }
  }
  return best;
}
