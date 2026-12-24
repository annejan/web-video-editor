/**
 * How subtitles go along when the time of the film changes. A subtitle belongs to the pictures and the sound that it is
 * shown with: whatever moves those, moves it as much, and where they are taken away it goes too.
 */
import { subtitleEnd, subtitleIndex } from '../subtitles';
import type { Project, Subtitle, Track } from '../types';
import { clamp } from './clip';
import { newId } from '../factory';
import { clipEnd } from './query';
import type { ClipLocation } from './query';

export interface TimeRange {
  from: number;
  to: number;
}

/** Same project when there are no subtitles, when they are locked, or when nothing changes. */
export function mapSubtitles(p: Project, fn: (items: Subtitle[]) => Subtitle[]): Project {
  const { subtitles } = p;
  if (!subtitles || subtitles.locked) return p;
  const items = fn(subtitles.items);
  return items === subtitles.items ? p : { ...p, subtitles: { ...subtitles, items } };
}

/** Takes [from, to) out. A subtitle that crosses an edge gets shorter, one that lies in it goes. */
export function removeTime(items: Subtitle[], { from, to }: TimeRange): Subtitle[] {
  if (to <= from || subtitleIndex(items, from) === items.length) return items;
  const map = (frame: number) => (frame <= from ? frame : frame < to ? from : frame - (to - from));
  return items.flatMap((s) => {
    const start = map(s.start);
    const duration = map(subtitleEnd(s)) - start;
    if (duration < 1) return [];
    return [start === s.start && duration === s.duration ? s : { ...s, start, duration }];
  });
}

/** Makes room. A subtitle that crosses the place goes on after it, or with `stretch` is shown all the way. */
export function insertTime(items: Subtitle[], at: number, length: number, stretch: boolean): Subtitle[] {
  if (length <= 0 || subtitleIndex(items, at) === items.length) return items;
  return items.flatMap((s) => {
    if (s.start >= at) return [{ ...s, start: s.start + length }];
    if (subtitleEnd(s) <= at) return [s];
    if (stretch) return [{ ...s, duration: s.duration + length }];
    return [{ ...s, duration: at - s.start }, { ...s, id: newId(), start: at + length, duration: subtitleEnd(s) - at }];
  });
}

/** Frames that the subtitles from `frame` on can go to the left; Infinity when there are none. */
export function subtitleRoom({ subtitles }: Project, frame: number): number {
  const items = subtitles && !subtitles.locked ? subtitles.items : [];
  const next = items.findIndex((s) => s.start >= frame);
  if (next < 0) return Infinity;
  return items[next]!.start - (next > 0 ? subtitleEnd(items[next - 1]!) : 0);
}

export const shiftSubtitles = (p: Project, frame: number, by: number): Project =>
  mapSubtitles(p, (items) => (items.some((s) => s.start >= frame)
    ? items.map((s) => (s.start >= frame ? { ...s, start: s.start + by } : s)) : items));

/**
 * The track that carries the film: the lowest video track in use, or the highest audio track where there is no picture.
 * An edit that shifts only some tracks takes the subtitles along when this is one of them.
 */
export function leadTrack({ tracks }: Project): Track | null {
  const used = (t: Track) => t.clips.length > 0;
  return tracks.findLast((t) => t.kind === 'video' && used(t)) ?? tracks.find(used) ?? null;
}

/** Frames by which the first clip from `frame` on has moved to the left on a track; null when there is none left. */
function movedLeft(before: Track, after: Project, frame: number): number | null {
  const places = new Map(after.tracks.find((t) => t.id === before.id)?.clips.map((c) => [c.id, c.start]));
  for (const clip of before.clips) {
    const start = clip.start >= frame ? places.get(clip.id) : undefined;
    if (start !== undefined) return clip.start - start;
  }
  return null;
}

/**
 * Subtitles after a ripple; `removed` tells what it took out of a track. Linked clips on other tracks may have kept the
 * later clips from closing up completely, and then the subtitles do not either.
 */
export function followRemoval(before: Project, after: Project, removed: (track: Track) => TimeRange[]): Project {
  const lead = leadTrack(before);
  if (!lead) return after;
  let closed = 0;
  const cuts = removed(lead).map(({ from, to }) => {
    const length = clamp((movedLeft(lead, after, to) ?? Infinity) - closed, 0, to - from);
    closed += length;
    return { from: to - length, to };
  });
  return mapSubtitles(after, (items) => cuts.reduceRight(removeTime, items));
}

/** Subtitles after a ripple trim of linked clips: `growth` frames more or less at their start or end. */
export function followTrim(
  before: Project, after: Project, trimmed: readonly ClipLocation[], edge: 'start' | 'end', growth: number,
): Project {
  const lead = leadTrack(before);
  const clip = trimmed.find((l) => l.track === lead)?.clip;
  if (!lead || !clip) return after;
  const at = edge === 'start' ? clip.start : clipEnd(clip);
  if (growth > 0) return mapSubtitles(after, (items) => insertTime(items, at, growth, true));
  const cut = edge === 'start' ? { from: at, to: at - growth } : { from: at + growth, to: at };
  const missing = -growth - (movedLeft(lead, after, clipEnd(clip)) ?? -growth);
  return mapSubtitles(after, (items) => insertTime(removeTime(items, cut), clipEnd(clip) + growth, missing, false));
}

/** Everything at the same time in another frame rate. */
export function rescaleSubtitles(items: Subtitle[], ratio: number): Subtitle[] {
  let end = 0;
  return items.map((s) => {
    const start = Math.max(end, Math.round(s.start * ratio));
    end = Math.max(start + 1, Math.round(subtitleEnd(s) * ratio));
    return { ...s, start, duration: end - start };
  });
}
