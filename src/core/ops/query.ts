/** Read-only questions about a project. */
import { framesToSeconds, MAX_FRAME } from '../time';
import type { Asset, Clip, Id, MediaClip, Project, Rational, Track, TrackKind } from '../types';

/** Fractions of a frame by which a clip may pass the start and the end of its source: container times are rounded. */
const HEAD_TOLERANCE = 1e-3;
export const TAIL_TOLERANCE = 0.1;

export interface ClipLocation {
  track: Track;
  clip: Clip;
  trackIndex: number;
  clipIndex: number;
}

/** First frame after the clip. */
export const clipEnd = (clip: Clip): number => clip.start + clip.duration;

export function findClip(project: Project, id: Id): ClipLocation | null {
  for (const [trackIndex, track] of project.tracks.entries()) {
    const clipIndex = track.clips.findIndex((c) => c.id === id);
    if (clipIndex >= 0) return { track, clip: track.clips[clipIndex]!, trackIndex, clipIndex };
  }
  return null;
}

/** Every clip with its place, optionally only those that match. */
export function locateClips(project: Project, match: (clip: Clip, track: Track) => boolean): ClipLocation[] {
  return project.tracks.flatMap((track, trackIndex) =>
    track.clips.flatMap((clip, clipIndex) => (match(clip, track) ? [{ track, clip, trackIndex, clipIndex }] : [])));
}

/** The given clips that exist and everything linked to them, in timeline order per track. Includes locked tracks. */
export function locateLinked(project: Project, ids: Iterable<Id>): ClipLocation[] {
  const wanted = new Set(ids);
  const links = new Set<Id>();
  for (const track of project.tracks) {
    for (const clip of track.clips) if (clip.linkId !== null && wanted.has(clip.id)) links.add(clip.linkId);
  }
  return locateClips(project, (c) => wanted.has(c.id) || (c.linkId !== null && links.has(c.linkId)));
}

export const linkedClips = (project: Project, ids: Iterable<Id>): Id[] => locateLinked(project, ids).map((l) => l.clip.id);

/** Pictures are taken this far into a frame: container time stamps are rounded, so the exact start can miss. */
const SAMPLE_POINT = 0.25;

/** Seconds from one frame of the clip to the next in the source: negative in a reversed clip, 0 in a freeze frame. */
export const sourceStep = (clip: MediaClip, fps: Rational): number =>
  (clip.frozen ? 0 : framesToSeconds(1, fps) * (clip.reversed ? -clip.speed : clip.speed));

/** Source time of the picture that the clip shows `offset` frames from its start. It may lie outside the source. */
export function pictureTime(clip: MediaClip, offset: number, fps: Rational): number {
  // Backwards, a frame begins at its end. The point where the picture is taken stays the same.
  return clip.sourceIn + (offset + (clip.reversed ? 1 - SAMPLE_POINT : SAMPLE_POINT)) * sourceStep(clip, fps);
}

/** The part of the source that the clip uses, in seconds. */
export function sourceRange(clip: MediaClip, fps: Rational): { from: number; to: number } {
  const end = Math.max(0, clip.sourceIn + clip.duration * sourceStep(clip, fps));
  return { from: Math.min(clip.sourceIn, end), to: Math.max(clip.sourceIn, end) };
}

/** Below a quarter of the speed and above four times nothing sensible is left of a sound that keeps its pitch. */
export const canKeepPitch = (speed: number): boolean => speed >= 0.25 && speed <= 4;

/** A clip whose length its source does not limit: images, titles, colours, freeze frames. */
export const isStill = (project: Project, clip: Clip): boolean =>
  clip.kind !== 'media' || clip.frozen === true || project.assets[clip.assetId]?.kind === 'image';

/** Frames of source from the clip's in point to the end or the start of the file; may be a fraction less than whole. */
function framesTo(edge: 'start' | 'end', clip: MediaClip, asset: Asset, fps: Rational): number {
  const step = Math.abs(sourceStep(clip, fps));
  const end = asset.duration / step + TAIL_TOLERANCE;
  const at = clip.sourceIn / step;
  return edge === 'end' ? end - at : Math.min(at, end) + HEAD_TOLERANCE;
}

/** Frames the source allows from the clip's current in point, at its current speed. At least 1; Infinity for stills. */
export function maxClipDuration(project: Project, clip: Clip): number {
  if (clip.kind !== 'media' || isStill(project, clip)) return Infinity;
  const asset = project.assets[clip.assetId];
  if (!asset) return clip.duration;
  return Math.max(1, Math.floor(framesTo(clip.reversed ? 'start' : 'end', clip, asset, project.settings.fps)));
}

/** Frames of source that would play before the clip's first one. */
export function headRoom(project: Project, clip: Clip): number {
  if (clip.kind !== 'media' || isStill(project, clip)) return Infinity;
  const asset = project.assets[clip.assetId];
  if (!asset) return 0;
  return Math.max(0, Math.floor(framesTo(clip.reversed ? 'end' : 'start', clip, asset, project.settings.fps)));
}

/** Frames of source that would play after the clip's last one. */
export const tailRoom = (project: Project, clip: Clip): number =>
  Math.max(0, maxClipDuration(project, clip) - clip.duration);

/** Array index of a track counted from the middle: V1 is the lowest video track, A1 the highest audio track. */
export function trackAtRank(project: Project, kind: TrackKind, rank: number): number {
  const videos = project.tracks.filter((t) => t.kind === 'video').length;
  const index = kind === 'video' ? videos - 1 - rank : videos + rank;
  return rank >= 0 && project.tracks[index]?.kind === kind ? index : -1;
}

export function rankOfTrack(project: Project, trackIndex: number): number {
  const videos = project.tracks.filter((t) => t.kind === 'video').length;
  return trackIndex < videos ? videos - 1 - trackIndex : trackIndex - videos;
}

/** Whether something ends beyond the last possible frame. Such a project could not be opened again. */
export const isTooLong = (project: Project): boolean =>
  [...project.tracks.map((t) => t.clips), project.subtitles?.items ?? []].some((spans) => spanEnd(spans.at(-1)) > MAX_FRAME);

const spanEnd = (span: { start: number; duration: number } | undefined): number => (span ? span.start + span.duration : 0);

export const countTracks = (project: Project, kind: TrackKind): number =>
  project.tracks.reduce((n, t) => n + (t.kind === kind ? 1 : 0), 0);

export const overlaps = (clip: Clip, start: number, end: number): boolean => clip.start < end && clipEnd(clip) > start;
