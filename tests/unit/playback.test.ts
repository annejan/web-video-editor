import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DecodedFrame, FrameSource } from '../../src/core/contracts';
import { ops } from '../../src/core/ops';
import { Clock } from '../../src/playback/clock';
import { streamKeys, upcomingStreams } from '../../src/playback/cuts';
import { SceneLoader } from '../../src/playback/scene-loader';
import { clipAt, newProject, put } from './helpers';

describe('Clock', () => {
  let real = 0;
  beforeEach(() => {
    real = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => real * 1000);
  });
  afterEach(() => void vi.restoreAllMocks());

  it('never runs backwards when the sound device corrects its delay, and is right again soon', () => {
    let delay = 0.104;
    const clock = new Clock(() => real - delay);
    let last = -Infinity;
    for (let i = 0; i < 120; i++) {
      real = i / 60;
      if (i === 10) delay = 0.184;
      if (i === 60) delay = 0.35;
      const now = clock.now();
      expect(now).toBeGreaterThanOrEqual(last);
      last = now;
    }
    expect(Math.abs(last - (real - delay))).toBeLessThan(0.02);
  });

  it('follows a jump forwards at once', () => {
    let jump = 0;
    const clock = new Clock(() => real + jump);
    clock.now();
    real = 0.016;
    jump = 0.5;
    expect(clock.now()).toBeCloseTo(0.516, 6);
  });
});

describe('streams', () => {
  it('runs one decoder on over a split, but not over a real cut', () => {
    let p = put(newProject(), 'silent', 'V1', 0, 100);
    p = ops.splitAt(p, { frame: 40 });
    p = ops.splitAt(p, { frame: 70 });
    const [first, second, third] = [0, 1, 2].map((i) => clipAt(p, 'V1', i).id);
    expect([...streamKeys(p)]).toEqual([[second, first], [third, first]]);
    expect(upcomingStreams(p, 30, 50).map((s) => s.key)).toEqual([first]);

    const trimmed = ops.trimClip(p, { id: second!, edge: 'start', delta: 5, ripple: true });
    expect(streamKeys(trimmed).get(second!)).toBeUndefined();
    const slower = ops.setSpeed(p, { id: third!, speed: 1.5 });
    expect(streamKeys(slower).get(third!)).toBeUndefined();
    const faded = ops.setTransition(p, second!, { type: 'crossfade', duration: 5 });
    expect(streamKeys(faded).get(second!)).toBeUndefined();
  });

  it('looks far ahead for a few cuts only', () => {
    let p = newProject();
    for (let i = 0; i < 12; i++) p = put(p, 'silent', 'V1', i * 5, 5, (i * 37) % 200);
    const starts = upcomingStreams(p, 0, 100, 12, 4).map((s) => s.time);
    expect(starts).toHaveLength(4);
    expect(upcomingStreams(p, 0, 100, 40, 4)).toHaveLength(8);
    expect(upcomingStreams(p, 0, 100)).toHaveLength(11);
  });
});

describe('SceneLoader', () => {
  it('draws the last picture of a layer whose next one is late', async () => {
    const p = put(newProject(), 'silent', 'V1', 0, 100);
    const frame = (timestamp: number): DecodedFrame => ({ image: {} as ImageBitmap, width: 1, height: 1, rotation: 0, timestamp });
    const answers: ((f: DecodedFrame | null) => void)[] = [];
    const source: FrameSource = {
      get: () => new Promise((resolve) => answers.push(resolve)), prepare() {}, retain() {}, dispose() {},
    };
    const loader = new SceneLoader(source);
    const key = clipAt(p, 'V1').id;
    const first = loader.load(p, 0, { patience: 5 });
    // A layer without any picture is waited for.
    await new Promise((resolve) => setTimeout(resolve, 20));
    answers[0]!(frame(0));
    expect(await first).toMatchObject({ late: false });
    const second = await loader.load(p, 1, { patience: 5 });
    expect(second.late).toBe(true);
    expect(second.frames.get(key)?.timestamp).toBe(0);
    // The late one is there by now.
    answers[1]!(frame(1));
    await Promise.resolve();
    expect((await loader.load(p, 2, { patience: 5 })).frames.get(key)?.timestamp).toBe(1);
  });
});
