/** Moving, trimming, slipping, cutting and removing clips. */
import type { Ops } from '../contracts';
import type { Clip, Id, MediaClip, Project } from '../types';
import { clamp, cutHead, fitExtras, retime, whole } from './clip';
import {
  clipEnd, findClip, headRoom, isStill, locateClips, locateLinked, maxClipDuration, sourceStep, TAIL_TOLERANCE, tailRoom,
} from './query';
import type { ClipLocation } from './query';
import { pullLeft, pullLeftTogether, pushRight } from './shift';
import type { Pinned } from './shift';
import { SUBTITLES } from '../subtitles';
import { followRemoval, followTrim, shiftSubtitles, subtitleRoom } from './subtitle-time';
import { freeShift, freeSubtitles, moveSubtitles, removeSubtitles, splitSubtitles } from './subtitles';
import { cutClips, finish, mapClips, overwriteWith, removeClips } from './tracks';

/** The clips and their partners, without the groups that a locked track holds in place. */
function movable(p: Project, ids: readonly Id[]): ClipLocation[] {
  const located = locateLinked(p, ids);
  const held = new Set(located.filter((l) => l.track.locked && l.clip.linkId !== null).map((l) => l.clip.linkId));
  return located.filter((l) => !l.track.locked && !held.has(l.clip.linkId));
}

export const moveClips: Ops['moveClips'] = (p, { ids, anchorId, deltaFrames, trackDelta }) => {
  const moving = movable(p, ids);
  const subtitles = freeSubtitles(p, ids);
  if (moving.length + subtitles.length === 0) return p;
  const kind = (findClip(p, anchorId)?.track ?? moving[0]?.track)?.kind;
  const low = -Math.min(...[...moving.map((m) => m.clip), ...subtitles].map((c) => c.start));
  const delta = freeShift(p, subtitles, Math.max(whole(deltaFrames), low), low);

  const vertical = moving.filter((m) => m.track.kind === kind);
  const fits = (by: number) => vertical.every((m) => {
    const target = p.tracks[m.trackIndex + by];
    return target !== undefined && target.kind === kind && !target.locked;
  });
  let tracks = clamp(whole(trackDelta), -p.tracks.length, p.tracks.length);
  while (tracks !== 0 && !fits(tracks)) tracks -= Math.sign(tracks);
  if (vertical.length === 0) tracks = 0;
  if (delta === 0 && tracks === 0) return p;

  const lifted = moveSubtitles(removeClips(p, new Set(moving.map((m) => m.clip.id))), subtitles, delta);
  return finish(p, overwriteWith(lifted, moving.map((m) => ({
    trackIndex: m.trackIndex + (m.track.kind === kind ? tracks : 0),
    clip: { ...m.clip, start: m.clip.start + delta },
  }))));
};

export const trimClip: Ops['trimClip'] = (p, { id, edge, delta, ripple: wanted = false }) => {
  const target = findClip(p, id);
  if (!target) return p;
  const edgeOf = edge === 'start' ? (c: Clip) => c.start : clipEnd;
  const group = locateLinked(p, [id]);
  const members = group.filter((l) => edgeOf(l.clip) === edgeOf(target.clip));
  if (members.some((m) => m.track.locked)) return p;
  // Rippling a start moves the rest of the clip's content, away from a partner that starts elsewhere.
  const ripple = wanted && (edge === 'end' || members.length === group.length);

  let low = -Infinity;
  let high = Infinity;
  for (const { clip, track, clipIndex } of members) {
    if (edge === 'start') {
      const before = track.clips[clipIndex - 1];
      low = Math.max(low, -headRoom(p, clip), ripple ? -Infinity : (before ? clipEnd(before) : 0) - clip.start);
      high = Math.min(high, clip.duration - 1);
    } else {
      const after = track.clips[clipIndex + 1];
      low = Math.max(low, 1 - clip.duration);
      high = Math.min(high, tailRoom(p, clip), ripple || !after ? Infinity : after.start - clipEnd(clip));
    }
  }
  const by = clamp(whole(delta), low, high);
  if (by === 0) return p;

  const { fps } = p.settings;
  const trimmed = new Set(members.map((m) => m.clip.id));
  const trim = (project: Project): Project => mapClips(project, (clip) => {
    if (!trimmed.has(clip.id)) return clip;
    if (edge === 'end') return fitExtras({ ...clip, duration: clip.duration + by });
    const cut = cutHead(clip, by, fps);
    // A ripple trim keeps the clip in its place and moves what follows.
    return fitExtras(ripple ? { ...cut, start: clip.start } : cut);
  });
  if (!ripple) return finish(p, trim(p));

  const growth = edge === 'start' ? -by : by;
  const ends = new Map(members.map((m) => [m.track.id, clipEnd(m.clip)]));
  const followers = locateClips(p, (c, t) => c.start >= (ends.get(t.id) ?? Infinity));
  const wishes = new Map(followers.map((f) => [f.clip.id, Math.abs(growth)]));
  const link = target.clip.linkId;
  const pinned: Pinned = (c, t) => !wishes.has(c.id) && (ends.has(t.id) || (link !== null && c.linkId === link));
  const rippled = growth > 0 ? trim(pushRight(p, wishes, pinned)) : pullLeft(trim(p), wishes, pinned);
  return finish(p, followTrim(p, rippled, members, edge, growth));
};

export const slipClip: Ops['slipClip'] = (p, { id, delta }) => {
  const group = locateLinked(p, [id]).filter((l) => !isStill(p, l.clip));
  if (group.length === 0 || group.some((l) => l.track.locked)) return p;
  const low = Math.max(...group.map((l) => -headRoom(p, l.clip)));
  const high = Math.min(...group.map((l) => tailRoom(p, l.clip)));
  const by = clamp(whole(delta), low, high);
  if (by === 0) return p;
  const ids = new Set(group.map((l) => l.clip.id));
  return mapClips(p, (clip) => {
    if (!ids.has(clip.id) || clip.kind !== 'media') return clip;
    return { ...clip, sourceIn: Math.max(0, clip.sourceIn + by * sourceStep(clip, p.settings.fps)) };
  });
};

export const splitAt: Ops['splitAt'] = (p, { frame, ids }) => {
  const chosen = ids && new Set(locateLinked(p, ids).map((l) => l.clip.id));
  const cut = cutClips(p, whole(frame), (c, t) => !t.locked && (!chosen || chosen.has(c.id)));
  return finish(p, ids ? splitSubtitles(cut, whole(frame), ids) : cut);
};

export const deleteClips: Ops['deleteClips'] = (p, { ids, ripple = false }) => {
  const doomed = new Set(locateLinked(p, ids).filter((l) => !l.track.locked).map((l) => l.clip.id));
  const removed = removeSubtitles(removeClips(p, doomed), ids);
  if (!ripple) return finish(p, removed);

  const wishes = new Map<Id, number>();
  const divided = new Map<Id, Set<Id | null>>();
  for (const track of p.tracks) {
    let gap = 0;
    const later = new Set<Id | null>();
    for (const clip of track.clips) {
      if (doomed.has(clip.id)) gap += clip.duration;
      else if (gap > 0) {
        wishes.set(clip.id, gap);
        if (clip.linkId !== null) later.add(clip.linkId);
      }
    }
    divided.set(track.id, later);
  }
  // Of a group with clips before and after the gap on one track, only the later ones close up.
  const closed = pullLeft(removed, wishes, (c, t) => !wishes.has(c.id) && divided.get(t.id)!.has(c.linkId));
  return finish(p, followRemoval(p, closed, (t) => t.clips.filter((c) => doomed.has(c.id)).map((c) => ({ from: c.start, to: clipEnd(c) }))));
};

export const closeGap: Ops['closeGap'] = (p, { trackId, frame }) => {
  const track = p.tracks.find((t) => t.id === trackId);
  if (!track || track.locked) return p;
  const at = whole(frame);
  const next = track.clips.findIndex((c) => clipEnd(c) > at);
  const first = track.clips[next];
  if (!first || first.start <= at) return p;
  const before = track.clips[next - 1];
  const gap = first.start - (before ? clipEnd(before) : 0);
  const wishes = new Map(track.clips.slice(next).map((c) => [c.id, gap]));
  const closed = pullLeft(p, wishes, (c, t) => t.id === trackId && !wishes.has(c.id));
  return finish(p, followRemoval(p, closed, (t) => (t.id === trackId ? [{ from: first.start - gap, to: first.start }] : [])));
};

export const insertSpace: Ops['insertSpace'] = (p, { frame, delta, trackId }) => {
  const by = whole(delta);
  const from = whole(frame);
  const later = locateClips(p, (c, t) => !t.locked && c.start >= from && (trackId === undefined || t.id === trackId));
  if (by === 0) return p;
  const along = trackId === undefined || trackId === SUBTITLES;
  if (by > 0) {
    const pushed = pushRight(p, new Map(later.map((l) => [l.clip.id, by])));
    return finish(p, along ? shiftSubtitles(pushed, from, by) : pushed);
  }
  const room = Math.min(-by, along ? subtitleRoom(p, from) : Infinity);
  const first = later[0]?.clip;
  const pulled = first ? pullLeftTogether(p, new Set(later.map((l) => l.clip.id)), room) : p;
  const moved = first ? first.start - findClip(pulled, first.id)!.clip.start : room;
  return finish(p, along && moved > 0 ? shiftSubtitles(pulled, from, -moved) : pulled);
};

export const MIN_SPEED = 0.01;
export const MAX_SPEED = 100;

export const setSpeed: Ops['setSpeed'] = (p, { id, speed, keepPitch }) => {
  const target = findClip(p, id);
  if (!target || !Number.isFinite(speed) || speed <= 0 || isStill(p, target.clip)) return p;
  const group = locateLinked(p, [id]).filter((l) => !isStill(p, l.clip)) as (ClipLocation & { clip: MediaClip })[];
  if (group.some((l) => l.track.locked)) return p;
  const next = clamp(speed, MIN_SPEED, MAX_SPEED);
  if (group.every((l) => l.clip.speed === next)) return p;

  // Parts of one group that start later keep their place in the content, so that picture and sound stay together.
  const pivot = Math.min(...group.map((l) => l.clip.start));
  const ids = new Set(group.map((l) => l.clip.id));
  const place = (clip: MediaClip, frame: number) => pivot + Math.round(((frame - pivot) * clip.speed) / next);
  const limits = new Map<number, number>();
  for (const { clip, track, clipIndex } of group) {
    const after = track.clips.slice(clipIndex + 1).find((c) => !ids.has(c.id));
    const end = clipEnd(clip);
    const limit = after?.start ?? Infinity;
    // Lengths are whole frames, so a clip that was fast may come back a little too long. More than that would cut
    // off content that a later change of speed does not bring back.
    if (place(clip, end) - limit > Math.ceil(clip.speed / next / 2)) return p;
    limits.set(end, Math.min(limits.get(end) ?? Infinity, limit));
  }
  const result = mapClips(p, (clip) => {
    if (!ids.has(clip.id) || clip.kind !== 'media') return clip;
    const start = place(clip, clip.start);
    const end = Math.min(place(clip, clipEnd(clip)), limits.get(clipEnd(clip))!);
    // At least one frame of source has to follow, however fast the clip is.
    const { duration } = p.assets[clip.assetId]!;
    const step = Math.abs(sourceStep({ ...clip, speed: next }, p.settings.fps));
    const sourceIn = clip.reversed
      ? clamp(clip.sourceIn, Math.min(duration, step), duration + TAIL_TOLERANCE * step)
      : Math.min(clip.sourceIn, Math.max(0, duration - step));
    const pitch = keepPitch === undefined ? {} : { keepPitch };
    const faster = retime({ ...clip, ...pitch, speed: next, start, sourceIn }, clip.speed / next);
    return fitExtras({ ...faster, duration: clamp(end - start, 1, maxClipDuration(p, faster)) });
  });
  // Parts of a group around another clip may have no room to close in on or move away from it.
  const collides = result.tracks.some((t) => t.clips.some((c, i) => i > 0 && clipEnd(t.clips[i - 1]!) > c.start));
  return collides ? p : finish(p, result);
};
