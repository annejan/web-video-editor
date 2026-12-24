import { describe, expect, it } from 'vitest';
import { evaluateAudio } from '../../src/core/evaluate';
import { ops } from '../../src/core/ops';
import type { Project } from '../../src/core/types';
import { validateProject } from '../../src/persist/validate';
import { clipAt, lock, mediaAt, newProject, put, track } from './helpers';

const speedOf = (p: Project) => ops.setSpeed(p, { id: clipAt(p, 'V1').id, speed: 2, keepPitch: true });
const pair = () => speedOf(put(newProject(), 'film', 'V1', 0, 200));
const flags = (p: Project) => p.tracks.flatMap((t) => t.clips.map((c) => (c.kind === 'media' ? c.keepPitch : null)));

describe('keepPitch', () => {
  it('is set together with the speed on picture and sound', () => {
    const p = pair();
    expect(flags(p)).toEqual([true, true]);
    expect(flags(ops.setSpeed(p, { id: clipAt(p, 'A1').id, speed: 3 }))).toEqual([true, true]);
  });

  it('is switched for linked clips together, but not on locked tracks', () => {
    const p = pair();
    const off = ops.setKeepPitch(p, { id: clipAt(p, 'V1').id, keepPitch: false });
    expect(flags(off)).toEqual([false, false]);
    expect(ops.setKeepPitch(off, { id: clipAt(p, 'V1').id, keepPitch: false })).toBe(off);
    const locked = lock(p, 'A1');
    expect(ops.setKeepPitch(locked, { id: clipAt(p, 'V1').id, keepPitch: false })).toBe(locked);
  });

  it('survives splitting, trimming, copying and a saved project', () => {
    let p = ops.splitAt(pair(), { frame: 40 });
    expect(flags(p)).toEqual([true, true, true, true]);
    p = ops.trimClip(p, { id: clipAt(p, 'V1', 1).id, edge: 'end', delta: -5 });
    p = ops.pasteClips(p, { data: ops.copyClips(p, [clipAt(p, 'V1').id, clipAt(p, 'A1').id]), frame: 300 }).project;
    expect(flags(p)).toEqual(Array(6).fill(true));
    expect(validateProject(JSON.parse(JSON.stringify(p)))).toEqual(p);
  });

  it('reaches the sound only where it makes a difference and is possible', () => {
    const heard = (speed: number, keepPitch: boolean | undefined) => {
      const p = put(newProject(), 'music', 'A1', 0, 200);
      return evaluateAudio(ops.setSpeed(p, { id: clipAt(p, 'A1').id, speed, keepPitch })).map((s) => s.keepPitch);
    };
    expect([0.25, 0.8, 4].flatMap((s) => heard(s, true))).toEqual([true, true, true]);
    expect([0.2, 1, 4.5].flatMap((s) => heard(s, true))).toEqual([false, false, false]);
    expect([...heard(2, false), ...heard(2, undefined)]).toEqual([false, false]);
  });

  it('is absent, and stays absent, in a project of before', () => {
    const p = put(newProject(), 'music', 'A1', 0, 200);
    const old = ops.setSpeed(p, { id: clipAt(p, 'A1').id, speed: 2 });
    const opened = validateProject(JSON.parse(JSON.stringify(old)));
    expect(opened).toEqual(old);
    expect('keepPitch' in mediaAt(opened, 'A1')).toBe(false);
    const broken = JSON.parse(JSON.stringify(old)) as Project;
    Object.assign(track(broken, 'A1').clips[0]!, { keepPitch: 'yes' });
    expect(() => validateProject(broken)).toThrow(/keepPitch/);
  });
});
