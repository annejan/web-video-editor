/** Putting new clips on the timeline, and the clipboard. */
import type { ClipboardData, Ops } from '../contracts';
import {
  createColorClip, createMediaClip, createTitleClip, DEFAULT_STILL_SECONDS, DEFAULT_TITLE_STYLE, hasPicture, hasSound, newId,
} from '../factory';
import { adoptClipLuts, lutsOf } from '../lut';
import { framesToSeconds, secondsToFrames } from '../time';
import type { Clip, Id, Project, Subtitle, TrackKind } from '../types';
import { clamp, fitExtras, whole, withNewIds } from './clip';
import { addTrack } from './project';
import {
  clipEnd, countTracks, locateClips, locateLinked, maxClipDuration, overlaps, rankOfTrack, trackAtRank,
} from './query';
import { insertTime, mapSubtitles } from './subtitle-time';
import { freeShiftRight, placeSubtitles } from './subtitles';
import { cutClips, finish, insertClips, mapClips, overwriteWith } from './tracks';

interface Range {
  start: number;
  end: number;
}

/**
 * Rank of an unlocked track where the range is free: the preferred one, else the nearest outwards, else the nearest
 * towards the middle, else -1. Clips with a link in `yielding` do not count: their partners make way as well.
 */
function freeRank(p: Project, kind: TrackKind, preferred: number, range: Range | null, yielding: ReadonlySet<Id>): number {
  const count = countTracks(p, kind);
  const ranks = Array.from({ length: count }, (_, rank) => rank);
  const order = [...ranks.filter((r) => r >= preferred), ...ranks.filter((r) => r < preferred).reverse()];
  return order.find((rank) => {
    const track = p.tracks[trackAtRank(p, kind, rank)]!;
    if (track.locked) return false;
    return !range || !track.clips.some((c) =>
      overlaps(c, range.start, range.end) && !(c.linkId !== null && yielding.has(c.linkId)));
  }) ?? -1;
}

/** Makes a new outermost track when `rank` is -1. */
function ensureTrack(p: Project, kind: TrackKind, rank: number): { project: Project; trackId: Id } {
  const project = rank < 0 ? addTrack(p, kind) : p;
  const index = trackAtRank(project, kind, rank < 0 ? countTracks(project, kind) - 1 : rank);
  return { project, trackId: project.tracks[index]!.id };
}

const nothing = (project: Project): { project: Project; clipIds: Id[] } => ({ project, clipIds: [] });

function placedOr(before: Project, after: Project, clips: readonly Clip[]): { project: Project; clipIds: Id[] } {
  const project = finish(before, after);
  return project === before ? nothing(before) : { project, clipIds: clips.map((c) => c.id) };
}

export const placeAsset: Ops['placeAsset'] = (p, a) => {
  const asset = p.assets[a.assetId];
  const given = a.trackId === null ? null : p.tracks.findIndex((t) => t.id === a.trackId);
  if (!asset || given === -1 || (given !== null && p.tracks[given]!.locked)) return nothing(p);
  const streams = a.streams ?? 'both';
  const kinds: TrackKind[] = [];
  if (streams !== 'audio' && hasPicture(asset)) kinds.push('video');
  if (streams !== 'video' && hasSound(asset)) kinds.push('audio');
  if (kinds.length === 0) return nothing(p);

  const { fps } = p.settings;
  const start = Math.max(0, whole(a.start));
  const still = asset.kind === 'image';
  const wantedIn = Number.isFinite(a.sourceIn) ? a.sourceIn! : 0;
  const sourceIn = still ? 0 : clamp(wantedIn, 0, Math.max(0, asset.duration - framesToSeconds(1, fps)));
  const sourceOut = Number.isFinite(a.sourceOut) ? a.sourceOut! : still ? wantedIn + DEFAULT_STILL_SECONDS : asset.duration;
  const length = Math.max(1, secondsToFrames(sourceOut - (still ? wantedIn : sourceIn), fps));
  const probe = createMediaClip(asset, { start, duration: length, sourceIn });
  const duration = Math.min(length, maxClipDuration(p, probe));

  // The track that was pointed at takes its own kind first; the other kind looks for a match opposite to it.
  if (given !== null && p.tracks[given]!.kind === 'audio') kinds.reverse();
  const preferred = given === null ? 0 : rankOfTrack(p, given);
  const range = a.mode === 'overwrite' ? { start, end: start + duration } : null;
  const yielding = new Set<Id>();
  const targets: Id[] = [];
  let project = p;
  for (const kind of kinds) {
    let trackId: Id;
    if (given !== null && p.tracks[given]!.kind === kind) {
      trackId = p.tracks[given]!.id;
      for (const c of p.tracks[given]!.clips) {
        if (c.linkId !== null && overlaps(c, start, start + duration)) yielding.add(c.linkId);
      }
    } else {
      ({ project, trackId } = ensureTrack(project, kind, freeRank(project, kind, preferred, range, yielding)));
    }
    targets.push(trackId);
  }

  const linkId = kinds.length > 1 ? newId() : null;
  const placed = targets.map((trackId) => ({
    trackIndex: project.tracks.findIndex((t) => t.id === trackId),
    clip: createMediaClip(asset, { start, duration, sourceIn, linkId }),
  }));
  if (a.mode === 'insert') {
    const cut = cutClips(project, start, (_, t) => !t.locked);
    const opened = mapClips(cut, (c, t) => (!t.locked && c.start >= start ? { ...c, start: c.start + duration } : c));
    project = mapSubtitles(insertClips(opened, placed), (items) => insertTime(items, start, duration, false));
  } else {
    project = overwriteWith(project, placed);
  }
  return placedOr(p, project, placed.map((x) => x.clip));
};

/** Places a clip without a source on a video track; without a track it goes where nothing is in its way. */
function placeGenerated(p: Project, trackId: Id | null, clip: Clip, above: boolean): { project: Project; clipIds: Id[] } {
  const given = p.tracks.find((t) => t.id === trackId);
  if ((trackId !== null && !given) || given?.locked) return nothing(p);
  let project = p;
  let target = given?.id;
  if (given?.kind !== 'video') {
    const range = { start: clip.start, end: clipEnd(clip) };
    let lowest = 0;
    if (above) {
      for (const l of locateClips(p, (c, t) => t.kind === 'video' && overlaps(c, range.start, range.end))) {
        lowest = Math.max(lowest, rankOfTrack(p, l.trackIndex) + 1);
      }
    }
    const rank = freeRank(p, 'video', lowest, range, new Set());
    ({ project, trackId: target } = ensureTrack(p, 'video', rank < lowest ? -1 : rank));
  }
  const trackIndex = project.tracks.findIndex((t) => t.id === target);
  return placedOr(p, overwriteWith(project, [{ trackIndex, clip }]), [clip]);
}

const stillSpan = (p: Project, start: number, duration: number | undefined) => ({
  start: Math.max(0, whole(start)),
  duration: Math.max(1, whole(duration ?? NaN, secondsToFrames(DEFAULT_STILL_SECONDS, p.settings.fps))),
});

export const placeTitle: Ops['placeTitle'] = (p, a) => {
  const fontSize = Math.max(1, Math.round((DEFAULT_TITLE_STYLE.fontSize * p.settings.height) / 1080));
  const clip = createTitleClip({ ...stillSpan(p, a.start, a.duration), title: { fontSize, ...a.title } });
  return placeGenerated(p, a.trackId, clip, true);
};

export const placeColor: Ops['placeColor'] = (p, a) =>
  placeGenerated(p, a.trackId, createColorClip({ ...stillSpan(p, a.start, a.duration), color: a.color }), false);

/** `trackOffset` counts tracks of the clip's kind from the middle: 0 is V1 or A1. */
export const copyClips: Ops['copyClips'] = (p, ids) => {
  const located = locateLinked(p, ids);
  const chosen = new Set(located.map((l) => l.clip.id));
  const items = located.map(({ clip, track, trackIndex, clipIndex }) => {
    const before = track.clips[clipIndex - 1];
    // A transition needs the clip that it comes from.
    const orphaned = clip.transitionIn && before && clipEnd(before) === clip.start && !chosen.has(before.id);
    return {
      clip: orphaned ? { ...clip, transitionIn: null } : clip,
      trackKind: track.kind,
      trackOffset: rankOfTrack(p, trackIndex),
    };
  });
  const subtitles = subtitlesOf(p, ids);
  const luts = lutsOf(p, items.map((i) => i.clip));
  return { items: renewIds(items), ...(subtitles.length ? { subtitles } : {}), ...(luts && { luts }) };
};

function subtitlesOf(p: Project, ids: Iterable<Id>): Omit<Subtitle, 'id'>[] {
  const wanted = new Set(ids);
  return (p.subtitles?.items ?? []).filter((s) => wanted.has(s.id)).map(({ start, duration, text }) => ({ start, duration, text }));
}

function renewIds(items: ClipboardData['items']): ClipboardData['items'] {
  const links = new Map<Id, Id>();
  return items.map((item) => {
    const old = item.clip.linkId;
    if (old !== null && !links.has(old)) links.set(old, newId());
    return { ...item, clip: withNewIds(item.clip, old === null ? null : links.get(old)!) };
  });
}

/**
 * Overwrites what is underneath. Tracks that are missing are added; when a target track is locked, the clips of
 * that kind all go to the first tracks further outwards that can take them.
 */
export const pasteClips: Ops['pasteClips'] = (p, { data, frame }) => {
  const usable = renewIds(data.items.filter(({ clip }) => clip.kind !== 'media' || p.assets[clip.assetId]));
  const at = Math.max(0, whole(frame));
  const subtitles = data.subtitles ?? [];
  const first = Math.min(...[...usable.map((i) => i.clip), ...subtitles].map((c) => c.start));
  if (usable.length === 0) return pasteSubtitles(p, subtitles, at - first);
  const delta = at - first;
  const adopted = adoptClipLuts(p, usable.map((i) => i.clip), data.luts);
  if (!adopted) return nothing(p);
  let { project } = adopted;
  const shifts: Record<TrackKind, number> = { video: 0, audio: 0 };
  for (const kind of ['video', 'audio'] as const) {
    const ranks = usable.filter((i) => i.trackKind === kind).map((i) => i.trackOffset);
    if (ranks.length === 0) continue;
    while (ranks.some((r) => p.tracks[trackAtRank(p, kind, r + shifts[kind])]?.locked)) shifts[kind]++;
    const needed = Math.max(...ranks) + shifts[kind] + 1;
    while (countTracks(project, kind) < needed) project = addTrack(project, kind);
  }
  const placed = usable.map((i, n) => {
    const clip = adopted.clips[n]!;
    return {
      trackIndex: trackAtRank(project, i.trackKind, i.trackOffset + shifts[i.trackKind]),
      // The frame rate may have changed since the copy, and with it the length that the source allows.
      clip: fitExtras({ ...clip, start: clip.start + delta, duration: Math.min(clip.duration, maxClipDuration(p, clip)) }),
    };
  });
  const result = placedOr(p, overwriteWith(project, placed), placed.map((x) => x.clip));
  if (subtitles.length === 0 || result.project === p) return result;
  const { project: complete, ids } = placeSubtitles(result.project, shifted(subtitles, delta), false);
  return { project: complete, clipIds: [...result.clipIds, ...ids] };
};

const shifted = <S extends { start: number }>(spans: readonly S[], by: number): S[] => spans.map((s) => ({ ...s, start: s.start + by }));

/** Without clips there is no time that they belong to, so they go together to the first place that is free. */
function pasteSubtitles(p: Project, subtitles: readonly Omit<Subtitle, 'id'>[], delta: number): { project: Project; clipIds: Id[] } {
  const by = freeShiftRight(p.subtitles?.items ?? [], subtitles, delta);
  const { project, ids } = placeSubtitles(p, shifted(subtitles, by), false);
  return { project, clipIds: ids };
}
