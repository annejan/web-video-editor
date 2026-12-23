import { describe, expect, it } from 'vitest';
import {
  addKeyframe, anim, ease, evalAnimated, freeFrame, moveKeyframe, removeAllKeyframes, removeKeyframe, retimeKeyframes, setAnimated,
} from '../../src/core/animated';
import type { Animated, Easing } from '../../src/core/types';
import { deepFreeze } from './helpers';

const ramp: Animated = deepFreeze({
  value: 9,
  keyframes: [{ frame: 0, value: 0, easing: 'linear' }, { frame: 10, value: 100, easing: 'hold' }, { frame: 20, value: 50, easing: 'linear' }],
});

describe('animated values', () => {
  it('evaluates before, between, on and after keyframes', () => {
    expect(evalAnimated(anim(3), 100)).toBe(3);
    expect([-5, 0, 2.5, 10, 19, 20, 99].map((f) => evalAnimated(ramp, f))).toEqual([0, 0, 25, 100, 100, 50, 50]);
  });

  it('eases from 0 to 1', () => {
    for (const easing of ['linear', 'hold', 'ease-in', 'ease-out', 'ease-in-out'] as Easing[]) {
      expect(ease(easing, 0)).toBe(0);
      expect(ease(easing, 1)).toBe(1);
      expect(ease(easing, 2)).toBe(1);
      let last = 0;
      for (let t = 0; t <= 1; t += 0.01) {
        expect(ease(easing, t)).toBeGreaterThanOrEqual(last);
        last = ease(easing, t);
      }
    }
    expect(ease('ease-in', 0.5)).toBeLessThan(0.5);
    expect(ease('ease-out', 0.5)).toBeGreaterThan(0.5);
    expect(ease('ease-in-out', 0.5)).toBeCloseTo(0.5);
  });

  it('sets the constant value, or a keyframe when there are any', () => {
    expect(setAnimated(anim(1), 5, 2)).toEqual(anim(2));
    const same = anim(1);
    expect(setAnimated(same, 5, 1)).toBe(same);
    expect(setAnimated(same, 5, NaN)).toBe(same);
    expect(setAnimated(ramp, 5, 7).keyframes[1]).toEqual({ frame: 5, value: 7, easing: 'linear' });
    expect(setAnimated(ramp, 10, 7).keyframes[1]).toEqual({ frame: 10, value: 7, easing: 'hold' });
    expect(setAnimated(ramp, 10, 100)).toBe(ramp);
  });

  it('adds a keyframe with the value and easing of its place', () => {
    expect(addKeyframe(anim(4), 3).keyframes).toEqual([{ frame: 3, value: 4, easing: 'linear' }]);
    expect(addKeyframe(ramp, 15).keyframes[2]).toEqual({ frame: 15, value: 100, easing: 'hold' });
    expect(addKeyframe(ramp, -4, 1, 'ease-in').keyframes[0]).toEqual({ frame: -4, value: 1, easing: 'ease-in' });
  });

  it('removes keyframes and keeps the value of the last one', () => {
    expect(removeKeyframe(ramp, 3)).toBe(ramp);
    expect(removeKeyframe(ramp, 10).keyframes.map((k) => k.frame)).toEqual([0, 20]);
    expect(removeKeyframe(addKeyframe(anim(4), 3, 8), 3)).toEqual(anim(8));
  });

  it('moves keyframes past others and onto others', () => {
    expect(moveKeyframe(ramp, 0, 15).keyframes.map((k) => [k.frame, k.value])).toEqual([[10, 100], [15, 0], [20, 50]]);
    expect(moveKeyframe(ramp, 0, 20).keyframes.map((k) => [k.frame, k.value])).toEqual([[10, 100], [20, 0]]);
    expect(moveKeyframe(ramp, 1, 5)).toBe(ramp);
    expect(moveKeyframe(ramp, 10, 10)).toBe(ramp);
  });

  it('removes all keyframes and keeps the value at a frame', () => {
    expect(removeAllKeyframes(ramp, 5)).toEqual(anim(50));
    const still = anim(3);
    expect(removeAllKeyframes(still, 5)).toBe(still);
  });

  it('finds a place next to other keyframes', () => {
    expect(freeFrame(ramp, 20, 10, 1)).toBe(11);
    expect(freeFrame(ramp, 20, 10, -1)).toBe(9);
    expect(freeFrame(ramp, 20, 5, 1)).toBe(5);
    expect(freeFrame(addKeyframe(ramp, 11), 12, 10, 1)).toBe(12);
  });

  it('keeps the later keyframe when two land on one frame', () => {
    expect(retimeKeyframes(ramp, (f) => Math.floor(f / 15)).keyframes).toEqual([
      { frame: 0, value: 100, easing: 'hold' }, { frame: 1, value: 50, easing: 'linear' },
    ]);
  });
});
