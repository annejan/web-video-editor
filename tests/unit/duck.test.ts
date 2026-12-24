import { describe, expect, it } from 'vitest';
import { findSpeech, LEVEL_HOP } from '../../src/audio/speech';
import { evalAnimated } from '../../src/core/animated';
import { duck } from '../../src/core/duck';
import type { Animated } from '../../src/core/types';

const flat = (value: number): Animated => ({ value, keyframes: [] });
const facts = (a: Animated) => a.keyframes.map((k) => [k.frame, Number(k.value.toFixed(4))]);

describe('lowering a volume', () => {
  it('goes down before the speech and comes up after it', () => {
    expect(facts(duck(flat(0.8), 500, [{ from: 100, to: 200 }, { from: 300, to: 320 }], 0.25, 10))).toEqual([
      [0, 0.8], [90, 0.8], [100, 0.2], [200, 0.2], [210, 0.8], [290, 0.8], [300, 0.2], [320, 0.2], [330, 0.8],
    ]);
  });

  it('keeps to the clip when the speech begins before it or ends after it', () => {
    expect(facts(duck(flat(1), 100, [{ from: -50, to: 20 }, { from: 95, to: 300 }], 0.5, 10))).toEqual([
      [0, 0.5], [20, 0.5], [30, 1], [85, 1], [95, 0.5],
    ]);
    // In the middle of a slope.
    expect(facts(duck(flat(1), 100, [{ from: -50, to: -5 }], 0.5, 10))).toEqual([[0, 0.75], [5, 1]]);
  });

  it('leaves a clip alone that nobody speaks over', () => {
    const volume = flat(1);
    expect(duck(volume, 100, [{ from: 200, to: 300 }], 0.5, 10)).toBe(volume);
    expect(duck(volume, 100, [], 0.5, 10)).toBe(volume);
  });

  it('keeps the keyframes that a trim has left outside the clip', () => {
    const volume: Animated = { value: 1, keyframes: [
      { frame: -60, value: 0, easing: 'linear' }, { frame: -10, value: 1, easing: 'linear' },
      { frame: 150, value: 1, easing: 'linear' }, { frame: 200, value: 0, easing: 'linear' },
    ] };
    expect(facts(duck(volume, 100, [{ from: 30, to: 60 }], 0.5, 10))).toEqual([
      [-60, 0], [-10, 1], [20, 1], [30, 0.5], [60, 0.5], [70, 1], [150, 1], [200, 0],
    ]);
  });

  it('keeps a jump where it is, also on a slope', () => {
    const volume: Animated = { value: 1, keyframes: [{ frame: 0, value: 1, easing: 'hold' }, { frame: 33, value: 0.5, easing: 'linear' }] };
    const low = duck(volume, 100, [{ from: 40, to: 60 }], 0.5, 20);
    expect(evalAnimated(low, 32)).toBeCloseTo(0.7, 5);
    expect(evalAnimated(low, 33)).toBeCloseTo(0.5 * (1 - 0.5 * (13 / 20)), 5);
  });

  it('multiplies with the keyframes that are there', () => {
    for (const easing of ['linear', 'ease-in', 'ease-in-out', 'hold'] as const) {
      const volume: Animated = { value: 1, keyframes: [{ frame: 20, value: 0.2, easing }, { frame: 160, value: 1.5, easing: 'linear' }] };
      const low = duck(volume, 300, [{ from: 60, to: 120 }], 0.5, 12);
      for (let frame = 0; frame < 300; frame++) {
        const down = 1 - Math.min(1, Math.max(60 - frame, frame - 120, 0) / 12);
        expect(Math.abs(evalAnimated(low, frame) - evalAnimated(volume, frame) * (1 - 0.5 * down)), `${easing}, frame ${frame}`).toBeLessThan(0.012);
      }
    }
  });
});

describe('finding speech', () => {
  /** Levels of parts of so many seconds each. */
  const levels = (...parts: [seconds: number, level: number][]) =>
    parts.flatMap(([seconds, level]) => Array.from({ length: Math.round(seconds / LEVEL_HOP) }, (_, i) => level + ((i * 7) % 5) - 2));
  const rounded = (input: number[], pause = 0.5) => findSpeech(input, pause).map(({ from, to }) => [Number(from.toFixed(2)), Number(to.toFixed(2))]);

  it('works in a silent room and in a noisy one', () => {
    for (const noise of [-120, -60, -42]) {
      const found = rounded(levels([2, noise], [1, -22], [2, noise], [0.5, -34], [0.1, -22], [2, noise])).flat();
      expect(found).toHaveLength(4);
      [1.94, 3.14, 4.94, 5.74].forEach((at, i) => expect(Math.abs(found[i]! - at), `${noise} dB, edge ${i}`).toBeLessThan(0.05));
    }
  });

  it('does not mind short pauses, clicks and silence', () => {
    expect(rounded(levels([1, -80], [1, -20], [0.4, -80], [1, -20], [1, -80]))).toEqual([[0.94, 3.54]]);
    expect(rounded(levels([1, -80], [0.04, -10], [1, -80], [1, -20], [1, -80]))).toEqual([[1.98, 3.18]]);
    expect(rounded(levels([3, -90]))).toEqual([]);
    expect(findSpeech([], 1)).toEqual([]);
  });
});
