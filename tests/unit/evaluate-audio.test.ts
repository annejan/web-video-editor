import { describe, expect, it } from 'vitest';
import type { GainPoint } from '../../src/core/contracts';
import { evaluateAudio } from '../../src/core/evaluate';
import { ops } from '../../src/core/ops';
import type { Clip, MediaClip, Project } from '../../src/core/types';
import { clipAt, newProject, put, track } from './helpers';

/** The value of the straight lines between the points. */
function at(points: GainPoint[], time: number): number {
  const next = points.findIndex((p) => p.time > time);
  if (next < 0) return points.at(-1)!.gain;
  if (next === 0) return points[0]!.gain;
  const [a, b] = [points[next - 1]!, points[next]!];
  return a.gain + ((b.gain - a.gain) * (time - a.time)) / (b.time - a.time);
}

const change = (p: Project, index: number, patch: Partial<MediaClip>) =>
  ops.updateClip(p, clipAt(p, 'A1', index).id, (c) => ({ ...c, ...patch } as Clip));

/** Two pieces of music that touch at two seconds. */
const row = () => put(put(newProject(), 'music', 'A1', 0, 50, 25), 'music', 'A1', 50, 50, 500);

describe('evaluateAudio', () => {
  it('gives one segment per clip', () => {
    const [a, b] = evaluateAudio(row());
    expect(a).toMatchObject({ assetId: 'music', start: 0, end: 2, sourceIn: 1, speed: 1, clipStartFrame: 0 });
    expect(a!.gain).toEqual([{ time: 0, gain: 1 }, { time: 2, gain: 1 }]);
    expect(a!.pan).toEqual([{ time: 0, gain: 0 }, { time: 2, gain: 0 }]);
    expect(b).toMatchObject({ start: 2, end: 4, sourceIn: 20, clipStartFrame: 50 });
    expect(a!.key).not.toBe(b!.key);
  });

  it('listens to mute and solo, and ignores video tracks', () => {
    let p = put(put(newProject(), 'film', 'V1', 0, 50), 'music', 'A2', 0, 50);
    expect(evaluateAudio(p).map((s) => s.assetId)).toEqual(['film', 'music']);
    p = ops.updateTrack(p, track(p, 'A2').id, { solo: true });
    expect(evaluateAudio(p).map((s) => s.assetId)).toEqual(['music']);
    p = ops.updateTrack(p, track(p, 'A2').id, { muted: true });
    expect(evaluateAudio(p)).toEqual([]);
  });

  it('multiplies fades and volume', () => {
    const p = change(row(), 0, { fadeIn: 25, fadeOut: 25, volume: { value: 0.5, keyframes: [] } });
    const [{ gain }] = evaluateAudio(p) as [ReturnType<typeof evaluateAudio>[0]];
    expect([0, 0.5, 1, 1.5, 2].map((t) => at(gain, t))).toEqual([0, 0.25, 0.5, 0.25, 0]);
    expect(gain).toHaveLength(3);
  });

  it('crosses over with constant power', () => {
    const p = row();
    const [a, b] = evaluateAudio(ops.setTransition(p, clipAt(p, 'A1', 1).id, { type: 'crossfade', duration: 25 }));
    expect([a!.end, b!.start]).toEqual([3, 2]);
    for (let t = 2; t <= 3; t += 0.01) expect(at(a!.gain, t) ** 2 + at(b!.gain, t) ** 2).toBeCloseTo(1, 2);
    expect(at(a!.gain, 1.9)).toBeCloseTo(1);
    expect(at(a!.gain, 3)).toBeCloseTo(0);
    expect(at(b!.gain, 2.5)).toBeCloseTo(Math.SQRT1_2, 2);
  });

  it('stops where the source stops', () => {
    let p = put(put(newProject(), 'film', 'A1', 0, 50, 195), 'music', 'A1', 50, 50);
    p = ops.setTransition(p, clipAt(p, 'A1', 1).id, { type: 'crossfade', duration: 25 });
    const [a] = evaluateAudio(p);
    expect(a!.end).toBeCloseTo(2.2);
    expect(a!.gain.at(-1)!.time).toBeCloseTo(2.2);
  });

  it('follows eased and held keyframes', () => {
    const p = change(row(), 1, {
      volume: { value: 1, keyframes: [{ frame: 0, value: 0, easing: 'ease-in' }, { frame: 25, value: 1, easing: 'hold' }, { frame: 40, value: 0.2, easing: 'linear' }] },
      pan: { value: 0, keyframes: [{ frame: 0, value: -1, easing: 'linear' }, { frame: 50, value: 1, easing: 'linear' }] },
    });
    const segment = evaluateAudio(p)[1]!;
    expect(at(segment.gain, 2.5)).toBeCloseTo(0.25, 2);
    expect(at(segment.gain, 3.59)).toBeCloseTo(1);
    expect(at(segment.gain, 3.6)).toBeCloseTo(0.2);
    expect(at(segment.gain, 4)).toBeCloseTo(0.2);
    expect(at(segment.pan, 3)).toBeCloseTo(0);
    segment.gain.forEach((point, i, all) => i > 0 && expect(point.time).toBeGreaterThan(all[i - 1]!.time));
  });

  it('passes on enabled audio effects with their animation', () => {
    let p = row();
    const { id } = clipAt(p, 'A1');
    p = ops.addEffect(ops.addEffect(p, id, 'eq'), id, 'lowpass');
    p = ops.updateEffect(p, id, clipAt(p, 'A1').effects[0]!.id, (e) => ({ ...e, enabled: false }));
    expect(evaluateAudio(p)[0]!.effects).toEqual([clipAt(p, 'A1').effects[1]]);
  });
});
