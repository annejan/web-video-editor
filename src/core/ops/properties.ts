/** Changes to what a clip looks and sounds like, and to its links. */
import type { Ops } from '../contracts';
import { effectDef } from '../effect-defs';
import { createEffect, newId } from '../factory';
import { adoptLut, pruneLuts } from '../lut';
import type { Clip, Id, Project } from '../types';
import { clamp, fitExtras, whole } from './clip';
import { findClip, isStill, locateLinked } from './query';
import { finish, mapClips } from './tracks';

/** Changes one clip on an unlocked track. */
const changeClip = (p: Project, id: Id, fn: (clip: Clip) => Clip): Project =>
  pruneLuts(mapClips(p, (clip, track) => (clip.id === id && !track.locked ? fn(clip) : clip)));

/**
 * For what does not move the clip: appearance, sound, fades, name. Place, length, source range, speed, direction and link have
 * their own operations and are left as they were. Fades are kept inside the clip; the one that was changed gives way.
 */
export const updateClip: Ops['updateClip'] = (p, id, fn) => changeClip(p, id, (old) => {
  const changed = fn(old);
  if (changed === old || changed.kind !== old.kind) return old;
  const kept = {
    id: old.id, start: old.start, duration: old.duration, linkId: old.linkId,
    ...(old.kind === 'media' ? {
      assetId: old.assetId, sourceIn: old.sourceIn, speed: old.speed, reversed: old.reversed, frozen: old.frozen,
    } : {}),
  };
  const next = { ...changed, ...kept } as Clip;
  // An absent flag stays absent.
  if (next.kind === 'media') {
    if (next.reversed === undefined) delete next.reversed;
    if (next.frozen === undefined) delete next.frozen;
  }
  const onlyIn = next.fadeIn !== old.fadeIn && next.fadeOut === old.fadeOut;
  return fitExtras(onlyIn ? { ...next, fadeIn: clamp(whole(next.fadeIn), 0, old.duration - old.fadeOut) } : next);
});

export const setKeepPitch: Ops['setKeepPitch'] = (p, { id, keepPitch }) => {
  const group = locateLinked(p, [id]).filter((l) => !isStill(p, l.clip));
  if (group.some((l) => l.track.locked)) return p;
  const ids = new Set(group.map((l) => l.clip.id));
  return mapClips(p, (clip) =>
    (clip.kind === 'media' && ids.has(clip.id) && (clip.keepPitch ?? false) !== keepPitch ? { ...clip, keepPitch } : clip));
};

export const setTransition: Ops['setTransition'] = (p, id, t) => changeClip(p, id, (clip) => {
  if (t === null) return clip.transitionIn === null ? clip : { ...clip, transitionIn: null };
  const duration = clamp(whole(t.duration, 1), 1, clip.duration);
  const old = clip.transitionIn;
  if (old?.type === t.type && old.duration === duration) return clip;
  return { ...clip, transitionIn: { type: t.type, duration } };
});

/** Does nothing for an unknown effect or one for the other kind of track. */
export const addEffect: Ops['addEffect'] = (p, clipId, type) => {
  const def = effectDef(type);
  if (!def || findClip(p, clipId)?.track.kind !== def.target) return p;
  return changeClip(p, clipId, (clip) => ({ ...clip, effects: [...clip.effects, createEffect(type)] }));
};

export const removeEffect: Ops['removeEffect'] = (p, clipId, effectId) => changeClip(p, clipId, (clip) =>
  (clip.effects.some((e) => e.id === effectId) ? { ...clip, effects: clip.effects.filter((e) => e.id !== effectId) } : clip));

export const updateEffect: Ops['updateEffect'] = (p, clipId, effectId, fn) => changeClip(p, clipId, (clip) => {
  const index = clip.effects.findIndex((e) => e.id === effectId);
  const old = clip.effects[index];
  if (!old) return clip;
  const next = fn(old);
  return next === old ? clip : { ...clip, effects: clip.effects.with(index, { ...next, id: old.id, type: old.type }) };
});

export const moveEffect: Ops['moveEffect'] = (p, clipId, effectId, toIndex) => changeClip(p, clipId, (clip) => {
  const from = clip.effects.findIndex((e) => e.id === effectId);
  const effect = clip.effects[from];
  if (!effect) return clip;
  const to = clamp(whole(toIndex, from), 0, clip.effects.length - 1);
  return to === from ? clip : { ...clip, effects: clip.effects.toSpliced(from, 1).toSpliced(to, 0, effect) };
});

export const setLut: Ops['setLut'] = (p, clipId, effectId, lut) => {
  const place = findClip(p, clipId);
  const effect = place?.clip.effects.find((e) => e.id === effectId);
  if (!effect || !effectDef(effect.type)?.lut || place!.track.locked) return p;
  if (lut === null) {
    return effect.lut === undefined ? p : updateEffect(p, clipId, effectId, ({ lut: _, ...rest }) => rest);
  }
  const adopted = adoptLut(p, lut, effect.lut);
  if (!adopted || adopted.id === effect.lut) return p;
  return updateEffect(adopted.project, clipId, effectId, (e) => ({ ...e, lut: adopted.id }));
};

function setLink(p: Project, ids: readonly Id[], linkId: Id | null): Project {
  const chosen = new Set(ids);
  return finish(p, mapClips(p, (clip, track) =>
    (chosen.has(clip.id) && !track.locked && clip.linkId !== linkId ? { ...clip, linkId } : clip)));
}

export const unlinkClips: Ops['unlinkClips'] = (p, ids) => setLink(p, ids, null);

/** Needs two clips on unlocked tracks. */
export const linkClips: Ops['linkClips'] = (p, ids) => {
  const chosen = new Set(ids);
  const clips = p.tracks.flatMap((t) => (t.locked ? [] : t.clips.filter((c) => chosen.has(c.id))));
  if (clips.length < 2) return p;
  const link = clips[0]!.linkId;
  const together = link !== null && clips.every((c) => c.linkId === link)
    && p.tracks.every((t) => t.clips.every((c) => c.linkId !== link || chosen.has(c.id)));
  return together ? p : setLink(p, ids, newId());
};
