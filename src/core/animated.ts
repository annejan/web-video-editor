import { MAX_FRAME } from './time';
import type { Animated, Easing, Keyframe } from './types';

export const anim = (value: number): Animated => ({ value, keyframes: [] });

/** Progress 0..1 along a segment, shaped by its easing. */
export function ease(easing: Easing, t: number): number {
  const x = Math.min(1, Math.max(0, t));
  switch (easing) {
    case 'hold':
      return x < 1 ? 0 : 1;
    case 'ease-in':
      return x * x;
    case 'ease-out':
      return 1 - (1 - x) * (1 - x);
    case 'ease-in-out':
      return x < 0.5 ? 2 * x * x : 1 - 2 * (1 - x) * (1 - x);
    default:
      return x;
  }
}

/** Index of the last keyframe at or before `frame`, -1 if there is none. */
function keyframeBefore(keyframes: readonly Keyframe[], frame: number): number {
  let low = 0;
  let high = keyframes.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (keyframes[middle]!.frame <= frame) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** `frame` is relative to the clip's start and may be fractional. */
export function evalAnimated(a: Animated, frame: number): number {
  const { keyframes } = a;
  if (keyframes.length === 0) return a.value;
  const index = keyframeBefore(keyframes, frame);
  if (index < 0) return keyframes[0]!.value;
  const from = keyframes[index]!;
  const to = keyframes[index + 1];
  if (!to) return from.value;
  return from.value + (to.value - from.value) * ease(from.easing, (frame - from.frame) / (to.frame - from.frame));
}

/** The same course with every value multiplied. */
export const scaleAnimated = (a: Animated, factor: number): Animated => ({
  value: a.value * factor, keyframes: a.keyframes.map((k) => ({ ...k, value: k.value * factor })),
});

/** Adds or changes the keyframe at `frame` if there are keyframes, else sets the constant value. */
export function setAnimated(a: Animated, frame: number, value: number): Animated {
  if (!Number.isFinite(value)) return a;
  if (a.keyframes.length > 0) return addKeyframe(a, frame, value);
  return a.value === value ? a : { ...a, value };
}

/**
 * Puts a keyframe at `frame`, by default with the value the animation has there. An existing keyframe keeps its
 * easing; a new one inside a segment takes that segment's easing.
 */
export function addKeyframe(a: Animated, frame: number, value: number = evalAnimated(a, frame), easing?: Easing): Animated {
  if (!Number.isFinite(frame) || !Number.isFinite(value)) return a;
  const at = Math.round(frame);
  const index = keyframeBefore(a.keyframes, at);
  const before = a.keyframes[index];
  if (before?.frame === at) {
    const next: Keyframe = { frame: at, value, easing: easing ?? before.easing };
    if (next.value === before.value && next.easing === before.easing) return a;
    return { ...a, keyframes: a.keyframes.with(index, next) };
  }
  const inSegment = before && index + 1 < a.keyframes.length;
  const keyframe: Keyframe = { frame: at, value, easing: easing ?? (inSegment ? before.easing : 'linear') };
  return { ...a, keyframes: a.keyframes.toSpliced(index + 1, 0, keyframe) };
}

/** Removing the last keyframe leaves its value as the constant value. */
export function removeKeyframe(a: Animated, frame: number): Animated {
  const index = a.keyframes.findIndex((k) => k.frame === frame);
  if (index < 0) return a;
  const keyframes = a.keyframes.toSpliced(index, 1);
  return { value: keyframes.length === 0 ? a.keyframes[index]!.value : a.value, keyframes };
}

/** The value that the animation has at `frame` becomes the constant value. */
export const removeAllKeyframes = (a: Animated, frame: number): Animated => (a.keyframes.length === 0 ? a : anim(evalAnimated(a, frame)));

/** A keyframe already at the destination is replaced. */
export function moveKeyframe(a: Animated, from: number, to: number): Animated {
  const target = Math.round(to);
  const moving = a.keyframes.find((k) => k.frame === from);
  if (!moving || !Number.isFinite(target) || target === from) return a;
  const others = a.keyframes.filter((k) => k !== moving && k.frame !== target);
  const keyframes = [...others, { ...moving, frame: target }].sort((x, y) => x.frame - y.frame);
  return { ...a, keyframes };
}

/** The first frame without another keyframe, from `to` on in steps of `step`: a keyframe that is moved harms no other. */
export function freeFrame(a: Animated, from: number, to: number, step: number): number {
  let frame = to;
  while (step !== 0 && frame !== from && a.keyframes.some((k) => k.frame === frame)) frame += step;
  return frame;
}

/** Maps the time of every keyframe. When two land on the same frame the later one stays: it shapes what follows. */
export function retimeKeyframes(a: Animated, map: (frame: number) => number): Animated {
  if (a.keyframes.length === 0) return a;
  const keyframes: Keyframe[] = [];
  for (const k of a.keyframes) {
    // Adding 0 turns -0 into 0.
    const frame = Math.min(MAX_FRAME, Math.max(-MAX_FRAME, Math.round(map(k.frame)))) + 0;
    if (keyframes.at(-1)?.frame === frame) keyframes.pop();
    keyframes.push({ ...k, frame });
  }
  return { ...a, keyframes };
}
