/** The direction in which clips play, and freeze frames. */
import { anim, evalAnimated } from '../animated';
import type { Ops } from '../contracts';
import { hasPicture } from '../factory';
import { secondsToFrames } from '../time';
import type { Clip, Id, MediaClip, Project, Track } from '../types';
import { fitExtras, mapAnimated, whole, withNewIds } from './clip';
import { clipEnd, findClip, isStill, locateLinked, pictureTime, sourceStep } from './query';
import type { ClipLocation } from './query';
import { insertTime, mapSubtitles } from './subtitle-time';
import { byStart, cutClips, finish, insertClips, mapClips, mapTracks } from './tracks';

/** Seconds that a freeze frame lasts when nothing else is asked, as in Kdenlive. */
const FREEZE_SECONDS = 2;

/** The same pictures in the other order. */
function turn(clip: MediaClip, fps: Project['settings']['fps']): MediaClip {
  const { reversed, ...rest } = clip;
  const sourceIn = Math.max(0, clip.sourceIn + clip.duration * sourceStep(clip, fps));
  return reversed ? { ...rest, sourceIn } : { ...rest, sourceIn, reversed: true };
}

export const setReversed: Ops['setReversed'] = (p, { id, reversed }) => {
  const group = locateLinked(p, [id]).filter((l) => !isStill(p, l.clip)) as (ClipLocation & { clip: MediaClip })[];
  if (group.some((l) => l.track.locked)) return p;
  const turning = group.filter((l) => (l.clip.reversed ?? false) !== reversed);
  if (turning.length === 0) return p;
  const ids = new Set(turning.map((l) => l.clip.id));
  // What is heard a second after the picture starts is, backwards, heard until a second before it ends.
  const both = Math.min(...turning.map((l) => l.clip.start)) + Math.max(...turning.map((l) => clipEnd(l.clip)));
  const result = mapTracks(p, (track) => {
    if (!track.clips.some((c) => ids.has(c.id))) return track.clips;
    return track.clips.map((clip) =>
      (clip.kind === 'media' && ids.has(clip.id) ? { ...turn(clip, p.settings.fps), start: both - clipEnd(clip) } : clip)).sort(byStart);
  });
  const collides = result.tracks.some((t) => t.clips.some((c, i) => i > 0 && clipEnd(t.clips[i - 1]!) > c.start));
  return collides ? p : finish(p, result);
};

const canFreeze = (p: Project, clip: Clip, track: Track): clip is MediaClip =>
  clip.kind === 'media' && track.kind === 'video' && !track.locked && !isStill(p, clip) && hasPicture(p.assets[clip.assetId]!);

/**
 * The clip whose picture a freeze frame at `frame` would hold: one of the given clips or their partners, else the
 * uppermost one there. Null if there is no moving picture.
 */
export function freezableAt(p: Project, frame: number, ids: readonly Id[] = []): Id | null {
  const chosen = new Set(locateLinked(p, ids).map((l) => l.clip.id));
  const here = p.tracks.flatMap((track) => (track.hidden ? [] : track.clips.filter((clip) =>
    clip.start <= frame && frame < clipEnd(clip) && canFreeze(p, clip, track))));
  return (here.find((c) => chosen.has(c.id)) ?? here[0])?.id ?? null;
}

export const freezeFrame: Ops['freezeFrame'] = (p, { id, frame, duration }) => {
  const nothing = { project: p, clipIds: [] };
  const found = findClip(p, id);
  const at = whole(frame, -1);
  if (!found || !canFreeze(p, found.clip, found.track) || at < found.clip.start || at > clipEnd(found.clip)) return nothing;
  const { clip } = found;
  const { fps } = p.settings;
  const length = Math.max(1, whole(duration ?? NaN, secondsToFrames(FREEZE_SECONDS, fps)));
  const offset = Math.min(at - clip.start, clip.duration - 1);
  const { duration: sourceEnd } = p.assets[clip.assetId]!;
  const { reversed: _, keepPitch: __, ...rest } = clip;
  // Before the first picture or after the last one, the still takes over how the clip appears or goes.
  const leads = at === clip.start;
  const ends = at === clipEnd(clip);
  const still = withNewIds(fitExtras(mapAnimated({
    ...rest,
    frozen: true,
    sourceIn: Math.min(Math.max(0, pictureTime(clip, offset, fps)), sourceEnd),
    speed: 1,
    start: at,
    duration: length,
    transitionIn: leads ? clip.transitionIn : null,
    fadeIn: leads ? clip.fadeIn : 0,
    fadeOut: ends ? clip.fadeOut : 0,
  }, (a) => anim(evalAnimated(a, offset)))), null);

  const trackIndex = p.tracks.indexOf(found.track);
  const plain = mapClips(p, (c) => {
    if (c.id !== clip.id) return c;
    if (leads) return { ...c, transitionIn: null, fadeIn: 0 };
    return ends ? { ...c, fadeOut: 0 } : c;
  });
  const cut = cutClips(plain, at, (_clip, track) => !track.locked);
  const opened = mapClips(cut, (c, track) => (!track.locked && c.start >= at ? { ...c, start: c.start + length } : c));
  // The still is the picture that a subtitle there was shown with, so the text stays up.
  const shifted = mapSubtitles(insertClips(opened, [{ trackIndex, clip: still }]), (items) => insertTime(items, at, length, true));
  const project = finish(p, shifted);
  return project === p ? nothing : { project, clipIds: [still.id] };
};
