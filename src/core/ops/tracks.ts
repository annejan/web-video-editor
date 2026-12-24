/** Building blocks for operations that change clips on tracks. */
import { newId } from '../factory';
import { pruneLuts } from '../lut';
import type { Clip, Id, Project, Track } from '../types';
import { leftOfCut, rightOfCut, settle, withNewIds } from './clip';
import { clipEnd, findClip, isTooLong, overlaps } from './query';

export const byStart = (a: Clip, b: Clip): number => a.start - b.start;

/** Replaces the clips of tracks; `fn` returns the same array when nothing changes on that track. */
export function mapTracks(p: Project, fn: (track: Track, index: number) => Clip[]): Project {
  let changed = false;
  const tracks = p.tracks.map((track, index) => {
    const clips = fn(track, index);
    if (clips === track.clips) return track;
    changed = true;
    return { ...track, clips };
  });
  return changed ? { ...p, tracks } : p;
}

/** Changes some clips in place in the order. The caller guarantees that they still fit. */
export function mapClips(p: Project, fn: (clip: Clip, track: Track) => Clip): Project {
  return mapTracks(p, (track) => {
    let changed = false;
    const clips = track.clips.map((clip) => {
      const next = fn(clip, track);
      if (next !== clip) changed = true;
      return next;
    });
    return changed ? clips : track.clips;
  });
}

export function removeClips(p: Project, ids: ReadonlySet<Id>): Project {
  return mapTracks(p, (track) => (track.clips.some((c) => ids.has(c.id)) ? track.clips.filter((c) => !ids.has(c.id)) : track.clips));
}

/** Puts clips on tracks where there is room for them. */
export function insertClips(p: Project, placed: readonly { trackIndex: number; clip: Clip }[]): Project {
  return mapTracks(p, (track, index) => {
    const added = placed.filter((x) => x.trackIndex === index).map((x) => x.clip);
    return added.length ? [...track.clips, ...added].sort(byStart) : track.clips;
  });
}

/**
 * Gives the right-hand parts of cut clips their own link, so that both sides are linked pairs again. A partner that
 * was not cut and lies on both sides holds everything together: then all parts keep the old link.
 */
function relinkCut(p: Project, links: ReadonlySet<Id>, from: number, to: number): Project {
  const renamed = new Map<Id, Id>();
  for (const link of links) renamed.set(link, newId());
  for (const track of p.tracks) {
    for (const c of track.clips) {
      if (c.linkId !== null && c.start < from && clipEnd(c) > to) renamed.delete(c.linkId);
    }
  }
  // A locked clip cannot take a new link, so its group stays as it was.
  for (const track of p.tracks) {
    if (track.locked) for (const c of track.clips) if (c.linkId !== null && c.start >= from) renamed.delete(c.linkId);
  }
  if (renamed.size === 0) return p;
  return mapClips(p, (c) => {
    const link = c.linkId !== null && c.start >= from ? renamed.get(c.linkId) : undefined;
    return link ? { ...c, linkId: link } : c;
  });
}

/** Clears [from, to) on tracks: clips there are removed, shortened or cut in two. */
export function clearRange(p: Project, trackIndexes: ReadonlySet<number>, from: number, to: number): Project {
  const { fps } = p.settings;
  const cutLinks = new Set<Id>();
  const next = mapTracks(p, (track, index) => {
    if (!trackIndexes.has(index) || !track.clips.some((c) => overlaps(c, from, to))) return track.clips;
    return track.clips.flatMap((clip) => {
      if (!overlaps(clip, from, to)) return [clip];
      const parts: Clip[] = [];
      if (clip.start < from) parts.push(leftOfCut(clip, from - clip.start));
      if (clipEnd(clip) > to) {
        const right = rightOfCut(clip, to - clip.start, fps);
        parts.push(parts.length ? withNewIds(right) : right);
      }
      if (parts.length === 2 && clip.linkId !== null) cutLinks.add(clip.linkId);
      return parts;
    });
  });
  return cutLinks.size ? relinkCut(next, cutLinks, from, to) : next;
}

/** Clears the place of every clip and puts them there. Clips with the same range are handled together, as linked pairs are. */
export function overwriteWith(p: Project, placed: readonly { trackIndex: number; clip: Clip }[]): Project {
  const ranges = new Map<string, { from: number; to: number; tracks: Set<number> }>();
  for (const { trackIndex, clip } of placed) {
    const key = `${clip.start}:${clip.duration}`;
    const range = ranges.get(key) ?? { from: clip.start, to: clipEnd(clip), tracks: new Set<number>() };
    range.tracks.add(trackIndex);
    ranges.set(key, range);
  }
  let next = p;
  for (const { from, to, tracks } of ranges.values()) next = clearRange(next, tracks, from, to);
  return insertClips(next, placed);
}

/** Cuts every matching clip that crosses `frame`. The left part keeps its id. */
export function cutClips(p: Project, frame: number, match: (clip: Clip, track: Track) => boolean): Project {
  const { fps } = p.settings;
  const cutLinks = new Set<Id>();
  const next = mapTracks(p, (track) => {
    const index = track.clips.findIndex((c) => c.start < frame && clipEnd(c) > frame);
    const clip = track.clips[index];
    if (!clip || !match(clip, track)) return track.clips;
    if (clip.linkId !== null) cutLinks.add(clip.linkId);
    const offset = frame - clip.start;
    return track.clips.toSpliced(index, 1, settle(leftOfCut(clip, offset)), withNewIds(settle(rightOfCut(clip, offset, fps))));
  });
  return cutLinks.size ? relinkCut(next, cutLinks, frame, frame) : next;
}

const follows = (track: Track, index: number): boolean => {
  const before = track.clips[index - 1];
  return before !== undefined && clipEnd(before) === track.clips[index]!.start;
};

/**
 * Every operation on clips ends here: removes transitions whose clip no longer follows another one while it did
 * before, links that have only one clip left and look-up tables that are no longer used. Refuses a change that puts a
 * clip beyond the last possible frame.
 */
export function finish(before: Project, after: Project): Project {
  if (after === before || isTooLong(after)) return before;
  const members = new Map<Id, number>();
  for (const track of after.tracks) {
    for (const { linkId } of track.clips) if (linkId !== null) members.set(linkId, (members.get(linkId) ?? 0) + 1);
  }
  return pruneLuts(mapTracks(after, (track, trackIndex) => {
    if (track.locked) return track.clips;
    const untouched = before.tracks[trackIndex]?.clips === track.clips;
    let changed = false;
    const clips = track.clips.map((clip, index) => {
      let next = clip;
      if (clip.linkId !== null && members.get(clip.linkId) === 1) next = { ...next, linkId: null };
      if (!untouched && clip.transitionIn && !follows(track, index)) {
        const old = findClip(before, clip.id);
        if (old && follows(old.track, old.clipIndex)) next = { ...next, transitionIn: null };
      }
      if (next !== clip) changed = true;
      return next;
    });
    return changed ? clips : track.clips;
  }));
}
