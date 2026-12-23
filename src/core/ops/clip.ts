/** Operations on a single clip. */
import { anim, evalAnimated, retimeKeyframes } from '../animated';
import { newId } from '../factory';
import type { Animated, Clip, Id, Rational } from '../types';
import { sourceStep } from './query';

export const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** Whole number for untrusted input; NaN and infinities become the fallback. */
export const whole = (value: number, fallback = 0): number => (Number.isFinite(value) ? Math.round(value) + 0 : fallback);

/** Keeps fades and the transition inside the clip. */
export function fitExtras(clip: Clip): Clip {
  const fadeIn = clamp(whole(clip.fadeIn), 0, clip.duration);
  const fadeOut = clamp(whole(clip.fadeOut), 0, clip.duration - fadeIn);
  let { transitionIn } = clip;
  if (transitionIn) {
    const duration = clamp(whole(transitionIn.duration, 1), 1, clip.duration);
    if (duration !== transitionIn.duration) transitionIn = { ...transitionIn, duration };
  }
  if (fadeIn === clip.fadeIn && fadeOut === clip.fadeOut && transitionIn === clip.transitionIn) return clip;
  return { ...clip, fadeIn, fadeOut, transitionIn };
}

/** Applies `fn` to every animated value of a clip. */
export function mapAnimated(clip: Clip, fn: (a: Animated) => Animated): Clip {
  const { x, y, scale, rotation, opacity } = clip.transform;
  const next: Clip = {
    ...clip,
    transform: { x: fn(x), y: fn(y), scale: fn(scale), rotation: fn(rotation), opacity: fn(opacity) },
    effects: clip.effects.map((e) => ({
      ...e, params: Object.fromEntries(Object.entries(e.params).map(([key, a]) => [key, fn(a)])),
    })),
  };
  return next.kind === 'media' ? { ...next, volume: fn(next.volume), pan: fn(next.pan) } : next;
}

/** Moves the first frame `by` frames later in the content (negative: earlier). The end of the content stays. */
export function cutHead(clip: Clip, by: number, fps: Rational): Clip {
  if (by === 0) return clip;
  const next = mapAnimated(clip, (a) => retimeKeyframes(a, (frame) => frame - by));
  const cut = { ...next, start: clip.start + by, duration: clip.duration - by };
  return cut.kind === 'media' ? { ...cut, sourceIn: Math.max(0, cut.sourceIn + by * sourceStep(cut, fps)) } : cut;
}

/** What is left of a clip that is cut at `offset` frames from its start. */
export const leftOfCut = (clip: Clip, offset: number): Clip => fitExtras({ ...clip, duration: offset, fadeOut: 0 });

export const rightOfCut = (clip: Clip, offset: number, fps: Rational): Clip =>
  fitExtras({ ...cutHead(clip, offset, fps), transitionIn: null, fadeIn: 0 });

/**
 * For the parts of a clip that is split: a value whose keyframes all lie before or all after the part does not change
 * in it, so it becomes a plain value. Otherwise setting it would make a slope from a keyframe that nobody sees.
 */
export const settle = (clip: Clip): Clip => mapAnimated(clip, (a) => {
  const { keyframes } = a;
  const outside = keyframes.length > 0 && (keyframes.at(-1)!.frame <= 0 || keyframes[0]!.frame >= clip.duration);
  return outside ? anim(evalAnimated(a, 0)) : a;
});

/** A copy that shares no ids with the original. */
export const withNewIds = (clip: Clip, linkId: Id | null = clip.linkId): Clip =>
  ({ ...clip, id: newId(), linkId, effects: clip.effects.map((e) => ({ ...e, id: newId() })) });

/** Stretches the animation along with the content. */
export const retime = <C extends Clip>(clip: C, ratio: number): C =>
  mapAnimated(clip, (a) => retimeKeyframes(a, (frame) => frame * ratio)) as C;
