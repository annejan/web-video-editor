import { evalAnimated } from './animated';
import type { Animated, Keyframe } from './types';

/** Frames between the keyframes that stand in for a curve times a slope. */
const CURVE_STEP = 5;

/**
 * Lowers an animated volume to `depth` times itself during the given stretches, in frames of the clip, with slopes of `fade`
 * frames before and after. All of it is written as keyframes, which can then be changed like any others. Stretches are
 * in order and at least two fades apart. Keyframes outside the clip, from before a trim, are lowered in the same way.
 */
export function duck(volume: Animated, duration: number, stretches: readonly { from: number; to: number }[], depth: number, fade: number): Animated {
  const near = stretches
    .map(({ from, to }) => ({ from: Math.round(from), to: Math.round(to) }))
    .filter(({ from, to }) => to + fade > 0 && from - fade < duration - 1 && to > from);
  if (near.length === 0) return volume;
  const factor = (frame: number): number => {
    let down = 0;
    for (const { from, to } of near) {
      const outside = Math.max(from - frame, frame - to, 0);
      down = Math.max(down, fade > 0 ? 1 - Math.min(1, outside / fade) : Number(outside === 0));
    }
    return 1 + (depth - 1) * down;
  };
  const old = volume.keyframes;
  const first = Math.min(0, old[0]?.frame ?? 0);
  const last = Math.max(duration - 1, old.at(-1)?.frame ?? 0);
  const inside = (frame: number) => Math.min(last, Math.max(first, frame));
  const bends = new Set<number>([first, last]);
  for (const { from, to } of near) for (const f of [from - fade, from, to, to + fade]) bends.add(inside(f));
  for (const { frame } of old) bends.add(frame);
  const frames = [...bends].sort((a, b) => a - b);

  const keyframes: Keyframe[] = [];
  const add = (frame: number, easing: Keyframe['easing'] = 'linear') =>
    keyframes.push({ frame, value: evalAnimated(volume, frame) * factor(frame), easing });
  frames.forEach((frame, i) => {
    const next = frames[i + 1];
    const from = old.findLast((k) => k.frame <= frame);
    const to = old.find((k) => k.frame > frame);
    const moves = !!from && !!to && from.value !== to.value;
    if (next === undefined || !moves) add(frame);
    else if (from.easing === 'hold' && factor(frame) === factor(next)) add(frame, 'hold');
    else if (from.easing === 'linear' && factor(frame) === factor(next)) add(frame);
    else if (from.easing === 'hold') {
      add(frame);
      // Straight up to the jump.
      if (next === to.frame && next - 1 > frame) add(next - 1);
    } else for (let f = frame; f < next; f += CURVE_STEP) add(f);
  });
  return { value: volume.value, keyframes: keyframes.filter((k, i) => !isIdle(keyframes, i, k)) };
}

/** In the middle of a level stretch, so it changes nothing. */
function isIdle(all: readonly Keyframe[], i: number, k: Keyframe): boolean {
  const before = all[i - 1];
  const after = all[i + 1];
  return !!before && before.value === k.value && (after === undefined || after.value === k.value);
}
