import { describe, expect, it } from 'vitest';
import { ops } from '../../src/core/ops';
import type { Clip, Project } from '../../src/core/types';
import { checkInvariants, clipAt, deepFreeze, lock, mediaAt, newProject, put, spans, track } from './helpers';

const names = (p: Project) => p.tracks.map((t) => t.name);

describe('settings', () => {
  it('takes only sensible values', () => {
    const p = ops.createProject({ width: 1280.4, height: NaN, background: 'red', fps: { num: 60000, den: 2002 } });
    expect(p.settings).toMatchObject({ width: 1280, height: 1080, background: '#000000', fps: { num: 30000, den: 1001 } });
    expect(ops.setSettings(p, { fps: { num: 0, den: 1 }, width: 1280 })).toBe(p);
    expect(ops.setSettings(p, { background: '#abcdef' }).settings.background).toBe('#abcdef');
  });

  it('keeps clips at the same time when the frame rate changes', () => {
    let p = put(put(newProject(), 'film', 'V1', 25, 50), 'silent', 'V1', 75, 33);
    p = ops.updateClip(p, clipAt(p, 'V1').id, (c) => ({
      ...c, fadeIn: 10, transform: { ...c.transform, x: { value: 0, keyframes: [{ frame: 25, value: 1, easing: 'linear' }] } },
    }));
    p = ops.addMarker(ops.setTransition(p, clipAt(p, 'V1', 1).id, { type: 'circle', duration: 25 }), 100);
    const fast = ops.setSettings(p, { fps: { num: 50, den: 1 } });
    expect(spans(fast, 'V1')).toEqual(['50-150', '150-216']);
    expect(spans(fast, 'A1')).toEqual(['50-150']);
    expect(clipAt(fast, 'V1')).toMatchObject({ fadeIn: 20, transform: { x: { keyframes: [{ frame: 50 }] } } });
    expect(clipAt(fast, 'V1', 1).transitionIn!.duration).toBe(50);
    expect(fast.markers[0]!.frame).toBe(200);
    expect(mediaAt(fast, 'V1').sourceIn).toBe(mediaAt(p, 'V1').sourceIn);
    expect(ops.setSettings(fast, { fps: { num: 25, den: 1 } })).toEqual(p);
  });

  it('keeps cuts joined, pairs equal and single frames alive at a lower rate', () => {
    let p = ops.setSettings(newProject(), { fps: { num: 60, den: 1 } });
    for (let i = 0; i < 40; i++) p = put(p, 'film', 'V1', i, 1, i);
    p = put(p, 'film', 'V1', 40, 300);
    const slow = ops.setSettings(p, { fps: { num: 24, den: 1 } });
    checkInvariants(slow, 1);
    expect(track(slow, 'V1').clips.map((c) => [c.start, c.duration])).toEqual(track(slow, 'A1').clips.map((c) => [c.start, c.duration]));
    track(slow, 'V1').clips.forEach((c: Clip, i, all) => i > 0 && expect(c.start).toBe(all[i - 1]!.start + all[i - 1]!.duration));
    expect(spans(slow, 'V1').at(-1)).toBe('40-136');
  });

  it('renames', () => {
    const p = ops.createProject();
    expect(ops.rename(p, p.name)).toBe(p);
    expect(ops.rename(p, 'Holiday').name).toBe('Holiday');
  });
});

describe('assets', () => {
  it('removes an asset with its clips, unless one is locked', () => {
    const p = put(put(newProject(), 'film', 'V1', 0, 50), 'silent', 'V1', 50, 50);
    const next = ops.removeAsset(p, 'film');
    expect(Object.keys(next.assets)).not.toContain('film');
    expect([spans(next, 'V1'), spans(next, 'A1')]).toEqual([['50-100'], []]);
    expect(ops.removeAsset(p, 'nope')).toBe(p);
    expect(ops.removeAsset(p, 'toString')).toBe(p);
    const locked = lock(p, 'A1');
    expect(ops.removeAsset(locked, 'film')).toBe(locked);
    expect(ops.addAssets(p, [])).toBe(p);
    expect(ops.addAssets(p, [p.assets.film!])).toBe(p);
  });
});

describe('tracks', () => {
  it('adds tracks outside and names them', () => {
    let p = ops.createProject();
    p = ops.addTrack(ops.addTrack(p, 'video'), 'audio');
    expect(names(p)).toEqual(['V3', 'V2', 'V1', 'A1', 'A2', 'A3']);
    expect(names(ops.addTrack(p, 'audio', 0))).toEqual(['V3', 'V2', 'V1', 'A4', 'A1', 'A2', 'A3']);
    expect(names(ops.addTrack(p, 'video', 99))).toEqual(['V3', 'V2', 'V1', 'V4', 'A1', 'A2', 'A3']);
  });

  it('moves tracks within their kind', () => {
    const p = ops.createProject();
    expect(names(ops.moveTrack(p, track(p, 'V2').id, 9))).toEqual(['V1', 'V2', 'A1', 'A2']);
    expect(names(ops.moveTrack(p, track(p, 'A2').id, 0))).toEqual(['V2', 'V1', 'A2', 'A1']);
    expect(ops.moveTrack(p, track(p, 'V2').id, 0)).toBe(p);
  });

  it('removes tracks and loosens partners', () => {
    const p = put(newProject(), 'film', 'V1', 0, 50);
    const next = ops.removeTrack(p, track(p, 'A1').id);
    expect(clipAt(next, 'V1').linkId).toBeNull();
    const locked = lock(p, 'A1');
    expect(ops.removeTrack(locked, track(locked, 'A1').id)).toBe(locked);
  });

  it('updates tracks, but never their identity or clips', () => {
    const p = put(newProject(), 'film', 'V1', 0, 50);
    const old = track(p, 'V1');
    const patch = { volume: -1, hidden: true, id: 'x', clips: [] } as Partial<typeof old>;
    expect(ops.updateTrack(p, old.id, patch).tracks[1]).toEqual({ ...old, volume: 0, hidden: true });
    expect(ops.updateTrack(p, old.id, { hidden: false })).toBe(p);
  });
});

describe('markers', () => {
  it('keeps them sorted, one per frame', () => {
    let p = ops.addMarker(ops.addMarker(ops.createProject(), 50), 20, 'Start');
    expect(p.markers.map((m) => [m.frame, m.name])).toEqual([[20, 'Start'], [50, 'Marker 1']]);
    expect(ops.addMarker(p, 50)).toBe(p);
    p = ops.addMarker(p, 50, 'End');
    expect(p.markers.map((m) => m.name)).toEqual(['Start', 'End']);
    const [first] = p.markers;
    expect(ops.updateMarker(p, first!.id, { frame: 70 }).markers.map((m) => m.name)).toEqual(['End', 'Start']);
    expect(ops.updateMarker(p, first!.id, { frame: 20 })).toBe(p);
    expect(ops.removeMarker(p, first!.id).markers).toHaveLength(1);
    expect(ops.removeMarker(p, 'nope')).toBe(p);
  });
});

describe('clip properties', () => {
  const p = put(newProject(), 'film', 'V1', 0, 50);
  const { id } = clipAt(p, 'V1');

  it('changes looks but not places', () => {
    const next = ops.updateClip(p, id, (c) => ({ ...c, name: 'New', start: 99, duration: 1, linkId: null, sourceIn: 5, blend: 'screen' } as Clip));
    expect(clipAt(next, 'V1')).toEqual({ ...clipAt(p, 'V1'), name: 'New', blend: 'screen' });
    expect(ops.updateClip(p, id, (c) => c)).toBe(p);
    const locked = lock(p, 'V1');
    expect(ops.updateClip(locked, id, (c) => ({ ...c, name: 'New' }))).toBe(locked);
  });

  it('lets the fade that changes give way to the other one', () => {
    const fade = (q: Project, patch: Partial<Clip>) => ops.updateClip(q, id, (c) => ({ ...c, ...patch } as Clip));
    const q = fade(p, { fadeOut: 20 });
    expect(clipAt(fade(q, { fadeIn: 45 }), 'V1')).toMatchObject({ fadeIn: 30, fadeOut: 20 });
    expect(clipAt(fade(fade(p, { fadeIn: 20 }), { fadeOut: 45.2 }), 'V1')).toMatchObject({ fadeIn: 20, fadeOut: 30 });
    expect(clipAt(fade(p, { fadeIn: NaN, fadeOut: -4 }), 'V1')).toMatchObject({ fadeIn: 0, fadeOut: 0 });
  });

  it('keeps transitions inside the clip', () => {
    const q = ops.setTransition(p, id, { type: 'zoom', duration: 999 });
    expect(clipAt(q, 'V1').transitionIn).toEqual({ type: 'zoom', duration: 50 });
    expect(ops.setTransition(q, id, { type: 'zoom', duration: 50 })).toBe(q);
    expect(clipAt(ops.setTransition(q, id, null), 'V1').transitionIn).toBeNull();
    expect(ops.setTransition(p, id, null)).toBe(p);
  });

  it('manages effects', () => {
    let q = ops.addEffect(ops.addEffect(p, id, 'blur'), id, 'sepia');
    expect(ops.addEffect(q, id, 'eq')).toBe(q);
    expect(ops.addEffect(q, id, 'nope')).toBe(q);
    const types = (x: Project) => clipAt(x, 'V1').effects.map((e) => e.type);
    const [blur, sepia] = clipAt(q, 'V1').effects;
    expect(blur!.params.radius).toEqual({ value: 10, keyframes: [] });
    expect(types(ops.moveEffect(q, id, blur!.id, 9))).toEqual(['sepia', 'blur']);
    expect(ops.moveEffect(q, id, blur!.id, -3)).toBe(q);
    q = ops.updateEffect(q, id, sepia!.id, (e) => ({ ...e, id: 'x', type: 'y', enabled: false }));
    expect(clipAt(q, 'V1').effects[1]).toEqual({ ...sepia, enabled: false });
    expect(types(ops.removeEffect(q, id, blur!.id))).toEqual(['sepia']);
    expect(ops.removeEffect(q, id, 'nope')).toBe(q);
  });

  it('links and unlinks', () => {
    const loose = ops.unlinkClips(p, [id]);
    expect([clipAt(loose, 'V1').linkId, clipAt(loose, 'A1').linkId]).toEqual([null, null]);
    expect(ops.unlinkClips(loose, [id])).toBe(loose);
    expect(ops.linkClips(loose, [id])).toBe(loose);
    const linked = ops.linkClips(loose, [id, clipAt(loose, 'A1').id]);
    expect(clipAt(linked, 'V1').linkId).toBe(clipAt(linked, 'A1').linkId);
    expect(clipAt(linked, 'V1').linkId).not.toBeNull();
    expect(ops.linkClips(linked, [id, clipAt(loose, 'A1').id])).toBe(linked);
  });
});

it('leaves its input alone', () => {
  const p = deepFreeze(put(newProject(), 'film', 'V1', 0, 50));
  expect(() => ops.splitAt(p, { frame: 20 })).not.toThrow();
});
