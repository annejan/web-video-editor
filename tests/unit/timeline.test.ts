import { describe, expect, test } from 'vitest';
import { createColorClip } from '../../src/core/factory';
import { ops } from '../../src/core/ops';
import type { Clip, Track } from '../../src/core/types';
import { tabStops } from '../../src/ui/timeline/clip-focus';
import { edgeScroller } from '../../src/ui/timeline/edge-scroll';
import { clipAtPixel, drawnClip, drawnClips, isPlain } from '../../src/ui/timeline/lane-geometry';

const row = (...spans: [start: number, duration: number][]): Clip[] =>
  spans.map(([start, duration]) => ({ ...createColorClip({ start, duration }), id: `c${start}` }));

describe('scrolling at the edges during a drag', () => {
  const LO = 100;
  const HI = 1000;

  test('a press in the middle scrolls as soon as the pointer is near an edge, faster further on', () => {
    const speed = edgeScroller(500);
    expect(speed(500, LO, HI)).toBe(0);
    expect(speed(140, LO, HI)).toBe(0);
    expect(speed(130, LO, HI)).toBeLessThan(0);
    expect(speed(90, LO, HI)).toBeLessThan(speed(130, LO, HI));
    expect(speed(990, LO, HI)).toBeGreaterThan(0);
    expect(speed(5000, LO, HI)).toBe(28);
  });

  test.each([[LO + 12, -1], [HI - 12, 1]])('a press at %i scrolls only after going on to that edge', (press, side) => {
    const speed = edgeScroller(press);
    expect(speed(press, LO, HI)).toBe(0);
    expect(speed(press + side * 9, LO, HI)).toBe(0);
    expect(speed(press - side * 15, LO, HI)).toBe(0);
    expect(speed(press, LO, HI)).toBe(0);
    expect(Math.sign(speed(press + side * 13, LO, HI))).toBe(side);
  });

  test('once the pointer has left the strip it was pressed in, the whole strip counts', () => {
    const speed = edgeScroller(HI - 12);
    speed(HI - 60, LO, HI);
    expect(speed(HI - 12, LO, HI)).toBeGreaterThan(0);
  });
});

describe('clips on the screen', () => {
  const window = { zoom: 0.1, origin: 0, from: 100, to: 300, room: 512 };

  test('only the clips near the view are drawn, and only the part of them that is', () => {
    const drawn = drawnClips(row([0, 900], [950, 100], [1100, 10], [2000, 5000], [8000, 10]), window);
    expect(drawn.map(({ start, end, left, right }) => [start, end, left, right])).toEqual([
      [95, 105, 100, 105], [110, 111, 110, 111], [200, 700, 200, 300],
    ]);
    expect(drawn.map(isPlain)).toEqual([false, true, false]);
  });

  test('a clip outside the range has a place at its edge', () => {
    for (const clip of row([0, 100], [9000, 100])) {
      const { left, right } = drawnClip(clip, window);
      expect(left).toBeGreaterThanOrEqual(100);
      expect(right).toBeLessThanOrEqual(300);
      expect(right).toBeGreaterThan(left);
    }
  });

  test('every pixel that a clip is drawn on finds it, or one that shares the pixel', () => {
    const clips = row(...Array.from({ length: 200 }, (_, i): [number, number] => [i * 23, 1 + (i * 7) % 20]));
    for (const zoom of [0.03, 0.1, 0.7, 3]) {
      const drawn = drawnClips(clips, { zoom, origin: 0, from: 0, to: 20_000, room: 20_000 });
      for (let pixel = 0; pixel < 1000; pixel++) {
        const here = drawn.filter((d) => d.left <= pixel && pixel < d.right).map((d) => d.clip.id);
        const found = clipAtPixel(clips, pixel, zoom);
        if (here.length === 0) expect(found).toBeNull();
        else expect(here).toContain(found?.id);
      }
    }
  });
});

describe('the clips that Tab reaches', () => {
  const tracks = (...rows: Clip[][]): Track[] => rows.map((clips) => ({ ...ops.createProject().tracks[0]!, clips }));
  const lanes = tracks(row([0, 10], [100, 10], [200, 10]), row([5, 10]), []);

  test('are the first ones in view, or the one that has the focus', () => {
    expect(tabStops(lanes, { from: 105, to: 300 }, null)).toEqual(['c100', null, null]);
    expect(tabStops(lanes, { from: 0, to: 300 }, 'c200')).toEqual(['c200', 'c5', null]);
  });

  test('there is one also when no clip is in view', () => {
    expect(tabStops(lanes, { from: 20, to: 90 }, null)).toEqual(['c100', null, null]);
    expect(tabStops(lanes, { from: 5000, to: 6000 }, null)).toEqual(['c200', null, null]);
    expect(tabStops(tracks([], []), { from: 0, to: 10 }, null)).toEqual([null, null]);
  });
});
