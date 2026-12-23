import { describe, expect, it } from 'vitest';
import { evalAnimated } from '../../src/core/animated';
import { findClip, linkedClips, maxClipDuration, ops } from '../../src/core/ops';
import { MAX_FRAME } from '../../src/core/time';
import type { Clip, Project } from '../../src/core/types';
import { validateProject } from '../../src/persist/validate';
import { checkInvariants, clipAt, deepFreeze, lock, mediaAt, newProject, put, spans, track } from './helpers';

const move = (p: Project, clips: Clip[], deltaFrames: number, trackDelta = 0) =>
  ops.moveClips(p, { ids: clips.map((c) => c.id), anchorId: clips[0]!.id, deltaFrames, trackDelta });

const pair = () => put(newProject(), 'film', 'V1', 100, 50, 50);

describe('helpers for the interface', () => {
  it('finds clips and their partners', () => {
    const p = pair();
    const v = clipAt(p, 'V1');
    expect(findClip(p, v.id)).toMatchObject({ trackIndex: 1, clipIndex: 0 });
    expect(findClip(p, 'nope')).toBeNull();
    expect(linkedClips(p, [v.id])).toEqual([v.id, clipAt(p, 'A1').id]);
    expect(maxClipDuration(p, v)).toBe(200);
    expect(maxClipDuration(p, { ...mediaAt(p, 'V1'), speed: 2 })).toBe(100);
    expect(maxClipDuration(p, { ...mediaAt(p, 'V1'), assetId: 'still' })).toBe(Infinity);
  });
});

describe('moving', () => {
  it('takes partners along and changes only the track of its own kind', () => {
    const p = pair();
    const moved = move(p, [clipAt(p, 'V1')], 30, -1);
    expect([spans(moved, 'V2'), spans(moved, 'V1'), spans(moved, 'A1')]).toEqual([['130-180'], [], ['130-180']]);
  });

  it('stops everything together at 0', () => {
    let p = pair();
    p = put(p, 'silent', 'V2', 20, 10);
    const moved = move(p, [clipAt(p, 'V1'), clipAt(p, 'V2')], -60);
    expect([spans(moved, 'V1'), spans(moved, 'A1'), spans(moved, 'V2')]).toEqual([['80-130'], ['80-130'], ['0-10']]);
  });

  it('overwrites what is underneath, but not the other moving clips', () => {
    let p = newProject();
    for (const start of [0, 50, 100, 150]) p = put(p, 'silent', 'V1', start, 50, start / 5);
    const [a, b] = track(p, 'V1').clips;
    const moved = move(p, [a!, b!], 25);
    expect(spans(moved, 'V1')).toEqual(['25-75', '75-125', '125-150', '150-200']);
    expect(track(moved, 'V1').clips.slice(0, 2).map((c) => c.id)).toEqual([a!.id, b!.id]);
    expect(mediaAt(moved, 'V1', 2).sourceIn).toBeCloseTo(20 / 25 + 1);
  });

  it('clamps the track change for the whole selection and passes over locked tracks', () => {
    let p = put(put(newProject(), 'silent', 'V1', 0, 10), 'silent', 'V2', 0, 10);
    expect(move(p, [clipAt(p, 'V1'), clipAt(p, 'V2')], 0, -1)).toBe(p);
    p = put(newProject(), 'silent', 'V1', 0, 10);
    expect(spans(move(p, [clipAt(p, 'V1')], 0, -9), 'V2')).toEqual(['0-10']);
    expect(move(p, [clipAt(p, 'V1')], 0, 5)).toBe(p);
    const three = lock(ops.addTrack(p, 'video'), 'V2');
    expect(spans(move(three, [clipAt(three, 'V1')], 0, -2), 'V3')).toEqual(['0-10']);
    expect(move(three, [clipAt(three, 'V1')], 0, -1)).toBe(three);
  });

  it('holds a pair in place when one half is locked', () => {
    const p = lock(pair(), 'A1');
    expect(move(p, [clipAt(p, 'V1')], 10)).toBe(p);
    expect(ops.slipClip(p, { id: clipAt(p, 'V1').id, delta: 5 })).toBe(p);
    expect(ops.trimClip(p, { id: clipAt(p, 'V1').id, edge: 'end', delta: -5 })).toBe(p);
    expect(ops.setSpeed(p, { id: clipAt(p, 'V1').id, speed: 2 })).toBe(p);
  });
});

describe('trimming', () => {
  const trim = (p: Project, edge: 'start' | 'end', delta: number, ripple = false, name = 'V1') =>
    ops.trimClip(p, { id: clipAt(p, name).id, edge, delta, ripple });

  it('moves both edges of a pair within the source', () => {
    const p = pair();
    expect(mediaAt(trim(p, 'start', 10), 'A1')).toMatchObject({ start: 110, duration: 40, sourceIn: 2.4 });
    expect(mediaAt(trim(p, 'start', -999), 'V1')).toMatchObject({ start: 50, duration: 100, sourceIn: 0 });
    expect(spans(trim(p, 'start', 999), 'V1')).toEqual(['149-150']);
    expect(spans(trim(p, 'end', 999), 'A1')).toEqual(['100-300']);
    expect(spans(trim(p, 'end', -999), 'A1')).toEqual(['100-101']);
  });

  it('gives the whole group the limit of the partner with the least room', () => {
    const p = put(pair(), 'music', 'A1', 160, 10);
    const longer = trim(p, 'end', 40);
    expect([spans(longer, 'V1'), spans(longer, 'A1')]).toEqual([['100-160'], ['100-160', '160-170']]);
    const q = put(pair(), 'silent', 'V1', 80, 10);
    const earlier = ops.trimClip(q, { id: clipAt(q, 'A1').id, edge: 'start', delta: -40 });
    expect([spans(earlier, 'V1'), spans(earlier, 'A1')]).toEqual([['80-90', '90-150'], ['90-150']]);
  });

  it('respects the source at any speed', () => {
    let p = pair();
    p = ops.setSpeed(p, { id: clipAt(p, 'V1').id, speed: 2 });
    expect(mediaAt(p, 'V1')).toMatchObject({ start: 100, duration: 25, sourceIn: 2 });
    expect(mediaAt(trim(p, 'end', 999), 'V1').duration).toBe(100);
    expect(mediaAt(trim(p, 'start', -999), 'V1')).toMatchObject({ start: 75, duration: 50, sourceIn: 0 });
    checkInvariants(trim(p, 'end', 999));
  });

  it('does not limit stills', () => {
    const p = put(newProject(), 'still', 'V1', 500, 50);
    expect(spans(trim(p, 'end', 5000), 'V1')).toEqual(['500-5550']);
    expect(spans(trim(p, 'start', -5000), 'V1')).toEqual(['0-550']);
  });

  it('ripples later clips, and their partners elsewhere', () => {
    let p = put(pair(), 'film', 'V1', 150, 50);
    p = put(p, 'silent', 'V1', 220, 10);
    const longer = trim(p, 'end', 30, true);
    expect(spans(longer, 'V1')).toEqual(['100-180', '180-230', '250-260']);
    expect(spans(longer, 'A1')).toEqual(['100-180', '180-230']);
    const shorter = trim(p, 'end', -20, true);
    expect(spans(shorter, 'V1')).toEqual(['100-130', '130-180', '200-210']);
    const head = trim(p, 'start', 20, true);
    expect(spans(head, 'V1')).toEqual(['100-130', '130-180', '200-210']);
    expect(mediaAt(head, 'V1').sourceIn).toBeCloseTo(2.8);
    expect(spans(trim(p, 'start', -20, true), 'A1')).toEqual(['100-170', '170-220']);
  });

  it('keeps keyframes on the content they belong to', () => {
    const base = pair();
    const p = deepFreeze(ops.updateClip(base, clipAt(base, 'V1').id, (c) => ({
      ...c,
      transform: { ...c.transform, opacity: { value: 1, keyframes: [{ frame: 0, value: 0, easing: 'linear' }, { frame: 40, value: 1, easing: 'linear' }] } },
    })));
    const at = (q: Project, frame: number, index = 0) => {
      const c = clipAt(q, 'V1', index);
      return evalAnimated(c.transform.opacity, frame - c.start);
    };
    const later = trim(p, 'start', 10);
    expect(at(later, 120)).toBeCloseTo(at(p, 120));
    expect(at(trim(later, 'start', -10), 105)).toBeCloseTo(at(p, 105));
    const split = ops.splitAt(p, { frame: 120 });
    expect(at(split, 110)).toBeCloseTo(at(p, 110));
    expect(at(split, 130, 1)).toBeCloseTo(at(p, 130));
  });

  it('shortens fades and transitions with the clip', () => {
    let p = pair();
    const { id } = clipAt(p, 'V1');
    p = ops.updateClip(p, id, (c) => ({ ...c, fadeIn: 20, fadeOut: 20 }));
    p = ops.setTransition(p, id, { type: 'crossfade', duration: 45 });
    expect(clipAt(trim(p, 'end', -20), 'V1')).toMatchObject({ fadeIn: 20, fadeOut: 10, transitionIn: { duration: 30 } });
  });
});

describe('transitions between neighbours', () => {
  const joined = () => {
    let p = put(put(newProject(), 'silent', 'V1', 0, 50), 'silent', 'V1', 50, 50);
    p = ops.setTransition(p, clipAt(p, 'V1', 1).id, { type: 'crossfade', duration: 10 });
    return deepFreeze(p);
  };
  const transition = (p: Project, index = 1) => clipAt(p, 'V1', index).transitionIn;

  it('go when the clips are pulled apart', () => {
    const p = joined();
    expect(transition(move(p, [clipAt(p, 'V1', 1)], 5))).toBeNull();
    expect(transition(ops.trimClip(p, { id: clipAt(p, 'V1').id, edge: 'end', delta: -5 }))).toBeNull();
    expect(transition(ops.deleteClips(p, { ids: [clipAt(p, 'V1').id] }), 0)).toBeNull();
  });

  it('stay when the clips stay together', () => {
    const p = joined();
    expect(transition(move(p, track(p, 'V1').clips, 5))).toEqual({ type: 'crossfade', duration: 10 });
    expect(transition(ops.trimClip(p, { id: clipAt(p, 'V1').id, edge: 'end', delta: -5, ripple: true }))).not.toBeNull();
    expect(transition(ops.splitAt(p, { frame: 25 }), 2)).not.toBeNull();
  });

  it('are kept on a clip that never had a neighbour', () => {
    let p = put(newProject(), 'silent', 'V1', 50, 50);
    p = ops.setTransition(p, clipAt(p, 'V1').id, { type: 'crossfade', duration: 10 });
    expect(transition(move(p, [clipAt(p, 'V1')], 5), 0)).not.toBeNull();
  });
});

describe('slipping', () => {
  it('shows later source for a positive delta, within the source', () => {
    const p = pair();
    const slip = (delta: number) => ops.slipClip(p, { id: clipAt(p, 'A1').id, delta });
    expect(mediaAt(slip(10), 'V1')).toMatchObject({ start: 100, duration: 50, sourceIn: 2.4 });
    expect(mediaAt(slip(-999), 'A1').sourceIn).toBe(0);
    expect(mediaAt(slip(999), 'V1').sourceIn).toBeCloseTo(8);
    expect(slip(0)).toBe(p);
  });
});

describe('splitting', () => {
  it('splits a pair into two pairs', () => {
    let p = pair();
    p = ops.updateClip(p, clipAt(p, 'V1').id, (c) => ({ ...c, fadeIn: 15, fadeOut: 5 }));
    p = ops.setTransition(p, clipAt(p, 'V1').id, { type: 'zoom', duration: 20 });
    const old = clipAt(p, 'V1');
    const split = ops.splitAt(p, { frame: 110, ids: [clipAt(p, 'A1').id] });
    expect(spans(split, 'V1')).toEqual(['100-110', '110-150']);
    expect(spans(split, 'A1')).toEqual(['100-110', '110-150']);
    const [left, right] = track(split, 'V1').clips;
    expect(left).toMatchObject({ id: old.id, linkId: old.linkId, fadeIn: 10, fadeOut: 0, transitionIn: { duration: 10 } });
    expect(right).toMatchObject({ fadeIn: 0, fadeOut: 5, transitionIn: null, sourceIn: 2.4 });
    expect(right!.linkId).toBe(clipAt(split, 'A1', 1).linkId);
    expect(right!.linkId).not.toBe(old.linkId);
  });

  it('cuts nothing at an edge, and only what was asked', () => {
    const p = put(pair(), 'silent', 'V2', 100, 50);
    expect(ops.splitAt(p, { frame: 100 })).toBe(p);
    expect(ops.splitAt(p, { frame: 150 })).toBe(p);
    const one = ops.splitAt(p, { frame: 120, ids: [clipAt(p, 'V2').id] });
    expect([spans(one, 'V2').length, spans(one, 'V1').length]).toEqual([2, 1]);
    const all = ops.splitAt(lock(p, 'V2'), { frame: 120 });
    expect([spans(all, 'V2').length, spans(all, 'V1').length]).toEqual([1, 2]);
  });
});

describe('deleting and gaps', () => {
  const row = () => {
    let p = newProject();
    for (const start of [0, 50, 100]) p = put(p, 'film', 'V1', start, 50);
    return put(p, 'silent', 'V1', 200, 10);
  };

  it('deletes partners too and closes the gap on request', () => {
    const p = row();
    const lifted = ops.deleteClips(p, { ids: [clipAt(p, 'V1', 1).id] });
    expect([spans(lifted, 'V1'), spans(lifted, 'A1')]).toEqual([['0-50', '100-150', '200-210'], ['0-50', '100-150']]);
    const closed = ops.deleteClips(p, { ids: [clipAt(p, 'V1', 0).id, clipAt(p, 'V1', 1).id], ripple: true });
    expect([spans(closed, 'V1'), spans(closed, 'A1')]).toEqual([['0-50', '100-110'], ['0-50']]);
    expect(ops.deleteClips(p, { ids: ['nope'], ripple: true })).toBe(p);
  });

  it('closes a gap only as far as the partners can follow', () => {
    let p = put(newProject(), 'silent', 'V1', 0, 50);
    p = put(p, 'music', 'A1', 0, 80);
    p = put(p, 'silent', 'V1', 50, 50);
    p = put(p, 'film', 'V1', 100, 50);
    expect(spans(p, 'A1')).toEqual(['0-80', '100-150']);
    const closed = ops.deleteClips(p, { ids: [clipAt(p, 'V1', 1).id], ripple: true });
    expect([spans(closed, 'V1'), spans(closed, 'A1')]).toEqual([['0-50', '80-130'], ['0-80', '80-130']]);
  });

  it('keeps the locked half of a pair', () => {
    const p = lock(row(), 'A1');
    const next = ops.deleteClips(p, { ids: [clipAt(p, 'V1').id] });
    expect(spans(next, 'V1')).toHaveLength(3);
    expect(track(next, 'A1')).toBe(track(p, 'A1'));
    // The link that is left with one clip goes as soon as that is allowed.
    expect(clipAt(lock(next, 'A1', false), 'A1').linkId).toBeNull();
  });

  it('removes the empty space at a frame', () => {
    const p = row();
    const { id } = track(p, 'V1');
    expect(spans(ops.closeGap(p, { trackId: id, frame: 160 }), 'V1').at(-1)).toBe('150-160');
    for (const frame of [20, 500, 200]) expect(ops.closeGap(p, { trackId: id, frame })).toBe(p);
    const start = put(newProject(), 'film', 'V1', 40, 10);
    const closed = ops.closeGap(start, { trackId: track(start, 'V1').id, frame: 0 });
    expect([spans(closed, 'V1'), spans(closed, 'A1')]).toEqual([['0-10'], ['0-10']]);
  });

  it('inserts and removes space on all or one track', () => {
    const p = put(put(row(), 'silent', 'V2', 110, 10), 'silent', 'V2', 90, 10);
    const wider = ops.insertSpace(p, { frame: 100, delta: 30 });
    expect(spans(wider, 'V1')).toEqual(['0-50', '50-100', '130-180', '230-240']);
    expect(spans(wider, 'V2')).toEqual(['90-100', '140-150']);
    expect(ops.insertSpace(wider, { frame: 130, delta: -999 })).toEqual(p);
    expect(ops.insertSpace(p, { frame: 100, delta: -5 })).toBe(p);
    const one = ops.insertSpace(p, { frame: 105, delta: 7, trackId: track(p, 'V2').id });
    expect([spans(one, 'V2'), spans(one, 'V1')]).toEqual([['90-100', '117-127'], spans(p, 'V1')]);
  });
});

describe('keyframes of split clips', () => {
  const key = (frame: number, value: number) => ({ frame, value, easing: 'linear' as const });
  const faded = () => {
    const p = put(newProject(), 'film', 'V1', 0, 200);
    return ops.updateClip(p, clipAt(p, 'A1').id, (c) => (c.kind === 'media' ? { ...c, volume: { value: 1, keyframes: [key(20, 1), key(40, 0.2)] } } : c));
  };

  it('become a plain value in a part where nothing changes', () => {
    const after = ops.splitAt(faded(), { frame: 100 });
    expect(mediaAt(after, 'A1').volume.keyframes).toHaveLength(2);
    expect(mediaAt(after, 'A1', 1).volume).toEqual({ value: 0.2, keyframes: [] });
    expect(mediaAt(ops.splitAt(faded(), { frame: 10 }), 'A1').volume).toEqual({ value: 1, keyframes: [] });
  });

  it('stay as they are in a part that they still shape, and after a trim', () => {
    const split = ops.splitAt(faded(), { frame: 30 });
    expect(mediaAt(split, 'A1', 1).volume.keyframes.map((k) => k.frame)).toEqual([-10, 10]);
    const p = faded();
    const trimmed = ops.trimClip(p, { id: clipAt(p, 'A1').id, edge: 'start', delta: 100 });
    expect(mediaAt(trimmed, 'A1').volume.keyframes.map((k) => k.frame)).toEqual([-80, -60]);
    expect(ops.trimClip(trimmed, { id: clipAt(p, 'A1').id, edge: 'start', delta: -100 })).toEqual(p);
  });
});

describe('the last possible frame', () => {
  it('is not passed, so that every project can be opened again', () => {
    let p = ops.placeTitle(newProject(), { trackId: null, start: 0, duration: 100 }).project;
    const { id } = clipAt(p, 'V1');
    const far = MAX_FRAME * 10;
    expect(ops.moveClips(p, { ids: [id], anchorId: id, deltaFrames: far, trackDelta: 0 })).toBe(p);
    expect(ops.trimClip(p, { id, edge: 'end', delta: far })).toBe(p);
    expect(ops.insertSpace(p, { frame: 0, delta: far })).toBe(p);
    expect(ops.placeTitle(p, { trackId: null, start: far })).toEqual({ project: p, clipIds: [] });
    expect(ops.placeAsset(p, { assetId: 'film', trackId: null, start: far, mode: 'overwrite' })).toEqual({ project: p, clipIds: [] });
    expect(ops.pasteClips(p, { data: ops.copyClips(p, [id]), frame: far })).toEqual({ project: p, clipIds: [] });
    expect(ops.addMarker(p, far).markers[0]!.frame).toBe(MAX_FRAME);
    p = ops.moveClips(p, { ids: [id], anchorId: id, deltaFrames: MAX_FRAME - 100, trackDelta: 0 });
    expect(clipAt(p, 'V1').start).toBe(MAX_FRAME - 100);
    expect(ops.setSettings(p, { fps: { num: 60, den: 1 } })).toBe(p);
    expect(validateProject(p)).toEqual(p);
  });
});

describe('speed', () => {
  it('keeps the source range', () => {
    const p = put(pair(), 'music', 'A1', 200, 10);
    const { id } = clipAt(p, 'V1');
    const slow = ops.setSpeed(p, { id, speed: 0.5 });
    expect([spans(slow, 'V1'), spans(slow, 'A1')]).toEqual([['100-200'], ['100-200', '200-210']]);
    expect(mediaAt(slow, 'V1')).toMatchObject({ sourceIn: 2, speed: 0.5 });
    expect(ops.setSpeed(p, { id, speed: 1 })).toBe(p);
    for (const speed of [0, -1, NaN, Infinity]) expect(ops.setSpeed(p, { id, speed })).toBe(p);
  });

  it('does nothing without room before the next clip, also when that is on the partner’s track', () => {
    const p = put(pair(), 'music', 'A1', 180, 10);
    expect(ops.setSpeed(p, { id: clipAt(p, 'V1').id, speed: 0.5 })).toBe(p);
    expect(spans(ops.setSpeed(p, { id: clipAt(p, 'V1').id, speed: 0.7 }), 'V1')).toEqual(['100-171']);
  });

  it('comes back to the old length between two clips, whatever the speed was', () => {
    let p = put(newProject(), 'film', 'V1', 0, 250);
    p = ops.splitAt(ops.splitAt(p, { frame: 90 }), { frame: 181 });
    const { id } = clipAt(p, 'V1', 1);
    for (const speed of [1.3, 3.3, 7, 20, 100]) {
      const back = ops.setSpeed(ops.setSpeed(p, { id, speed }), { id, speed: 1 });
      const { start, duration } = clipAt(back, 'V1', 1);
      expect(start).toBe(90);
      expect(Math.abs(duration - 91)).toBeLessThanOrEqual(Math.ceil(speed / 2));
      expect(mediaAt(back, 'V1', 1).speed).toBe(1);
    }
  });

  it('stretches keyframes with the content', () => {
    let p = pair();
    const { id } = clipAt(p, 'V1');
    p = ops.updateClip(p, id, (c) => ({ ...c, transform: { ...c.transform, x: { value: 0, keyframes: [{ frame: 20, value: 5, easing: 'linear' }] } } }));
    expect(clipAt(ops.setSpeed(p, { id, speed: 2 }), 'V1').transform.x.keyframes[0]!.frame).toBe(10);
  });

  it('keeps parts of a group in step around another clip', () => {
    let p = put(newProject(), 'film', 'V1', 0, 100);
    p = ops.placeTitle(p, { trackId: track(p, 'V1').id, start: 40, duration: 20 }).project;
    p = ops.deleteClips(p, { ids: [clipAt(p, 'V1', 1).id] });
    const fast = ops.setSpeed(p, { id: clipAt(p, 'A1').id, speed: 2 });
    expect([spans(fast, 'V1'), spans(fast, 'A1')]).toEqual([['0-20', '30-50'], ['0-50']]);
  });
});
