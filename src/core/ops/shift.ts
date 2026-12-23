/**
 * Shifting many clips at once, for ripple edits, gaps and the spacer. Linked clips move by the same amount, also
 * when that means less than was asked. Locked tracks stay where they are.
 */
import type { Clip, Id, Project, Track } from '../types';
import { mapClips } from './tracks';
import { clipEnd } from './query';

/** Frames per clip id; clips that are not listed have no wish of their own. */
export type Wishes = ReadonlyMap<Id, number>;
/** Clips that must stay put, even when a linked clip moves. */
export type Pinned = (clip: Clip, track: Track) => boolean;

interface Plan {
  shift: Map<Id, number>;
  /** Free clips that share a link. */
  groups: Map<Id, Clip[]>;
  free: Set<Id>;
  tracks: Track[];
}

const pinnedIds = (p: Project, pinned: Pinned): Set<Id> =>
  new Set(p.tracks.flatMap((track) => track.clips.filter((c) => pinned(c, track)).map((c) => c.id)));

/**
 * `held` clips stay, and so do their partners that have no wish of their own. (A linked group can lie on both sides
 * of a ripple; only its later clips on the rippled track then move.)
 */
function plan(p: Project, wishes: Wishes, held: ReadonlySet<Id>): Plan {
  const tracks = p.tracks.filter((t) => !t.locked);
  const heldLinks = new Set<Id>();
  for (const track of tracks) {
    for (const c of track.clips) if (c.linkId !== null && held.has(c.id)) heldLinks.add(c.linkId);
  }
  const groups = new Map<Id, Clip[]>();
  const shift = new Map<Id, number>();
  const free = new Set<Id>();
  for (const track of tracks) {
    for (const clip of track.clips) {
      const { id, linkId } = clip;
      const mayMove = !held.has(id) && (wishes.has(id) || linkId === null || !heldLinks.has(linkId));
      shift.set(id, mayMove ? (wishes.get(id) ?? 0) : 0);
      if (!mayMove) continue;
      free.add(id);
      if (linkId === null) continue;
      const group = groups.get(linkId);
      if (group) group.push(clip);
      else groups.set(linkId, [clip]);
    }
  }
  for (const group of groups.values()) {
    const most = Math.max(...group.map((c) => shift.get(c.id)!));
    for (const c of group) shift.set(c.id, most);
  }
  return { shift, groups, free, tracks };
}

const partners = ({ groups, free }: Plan, clip: Clip): Clip[] =>
  (clip.linkId !== null && free.has(clip.id) ? groups.get(clip.linkId)! : [clip]);

const apply = (p: Project, shift: ReadonlyMap<Id, number>, sign: 1 | -1): Project =>
  mapClips(p, (clip, track) => {
    const by = track.locked ? 0 : (shift.get(clip.id) ?? 0);
    return by === 0 ? clip : { ...clip, start: clip.start + sign * by };
  });

/** One attempt at `pushRight`. Gives the clip that would run into one that stays, if there is any. */
function push(state: Plan): Id | null {
  const { shift, free, tracks } = state;
  for (let changed = true; changed;) {
    changed = false;
    for (const track of tracks) {
      for (let i = 1; i < track.clips.length; i++) {
        const before = track.clips[i - 1]!;
        const clip = track.clips[i]!;
        const needed = clipEnd(before) + shift.get(before.id)! - clip.start;
        if (needed <= shift.get(clip.id)!) continue;
        if (!free.has(clip.id)) return before.id;
        for (const c of partners(state, clip)) shift.set(c.id, Math.max(needed, shift.get(c.id)!));
        changed = true;
      }
    }
  }
  return null;
}

/** Moves clips to the right by at least what they wish; what is in the way is pushed along. */
export function pushRight(p: Project, wishes: Wishes, pinned: Pinned = () => false): Project {
  const held = pinnedIds(p, pinned);
  for (;;) {
    const state = plan(p, wishes, held);
    const blocked = push(state);
    if (blocked === null) return apply(p, state.shift, 1);
    held.add(blocked);
  }
}

/**
 * Moves clips to the left by at most what they wish, as far as there is room. A clip that is held back holds back the
 * later clips on its track, so that no other gap closes.
 */
export function pullLeft(p: Project, wishes: Wishes, pinned: Pinned = () => false): Project {
  const state = plan(p, wishes, pinnedIds(p, pinned));
  const { shift, tracks } = state;
  const wanted = new Map(shift);
  for (let changed = true; changed;) {
    changed = false;
    for (const track of tracks) {
      let end = 0;
      let shifted = 0;
      let wished = 0;
      for (const clip of track.clips) {
        const own = shift.get(clip.id)!;
        const wish = wanted.get(clip.id)!;
        const possible = Math.min(own, clip.start - end + shifted, shifted + Math.max(0, wish - wished));
        if (possible < own) {
          for (const c of partners(state, clip)) shift.set(c.id, Math.min(possible, shift.get(c.id)!));
          changed = true;
        }
        end = clipEnd(clip);
        shifted = Math.min(own, possible);
        wished = wish;
      }
    }
  }
  return apply(p, shift, -1);
}

/** Moves a set of clips and their partners left by one common amount, limited by the tightest gap. */
export function pullLeftTogether(p: Project, ids: ReadonlySet<Id>, by: number): Project {
  const links = new Set<Id>();
  for (const track of p.tracks) {
    for (const c of track.clips) if (!track.locked && c.linkId !== null && ids.has(c.id)) links.add(c.linkId);
  }
  const moves = (c: Clip): boolean => ids.has(c.id) || (c.linkId !== null && links.has(c.linkId));
  let room = by;
  for (const track of p.tracks) {
    if (track.locked) continue;
    let end = 0;
    let previousMoves = false;
    for (const clip of track.clips) {
      const moving = moves(clip);
      if (moving && !previousMoves) room = Math.min(room, clip.start - end);
      end = clipEnd(clip);
      previousMoves = moving;
    }
  }
  if (room <= 0) return p;
  return mapClips(p, (clip, track) => (!track.locked && moves(clip) ? { ...clip, start: clip.start - room } : clip));
}
