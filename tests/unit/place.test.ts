import { describe, expect, it } from 'vitest';
import { ops } from '../../src/core/ops';
import { checkInvariants, clipAt, lock, mediaAt, newProject, put, spans, track } from './helpers';

const place = (p = newProject(), over: Partial<Parameters<typeof ops.placeAsset>[1]> = {}) =>
  ops.placeAsset(p, { assetId: 'film', trackId: track(p, 'V1').id, start: 0, mode: 'overwrite', ...over });

describe('placing assets', () => {
  it('starts with two video and two audio tracks', () => {
    const p = ops.createProject();
    expect(p.tracks.map((t) => t.name)).toEqual(['V2', 'V1', 'A1', 'A2']);
    expect(p.settings).toEqual({ width: 1920, height: 1080, fps: { num: 25, den: 1 }, sampleRate: 48000, background: '#000000' });
  });

  it('makes a linked pair on opposite tracks', () => {
    const { project, clipIds } = place();
    expect(spans(project, 'V1')).toEqual(['0-250']);
    expect(spans(project, 'A1')).toEqual(['0-250']);
    expect(clipIds).toEqual([clipAt(project, 'V1').id, clipAt(project, 'A1').id]);
    expect(clipAt(project, 'V1').linkId).toBe(clipAt(project, 'A1').linkId);
    expect(clipAt(project, 'V1').linkId).not.toBeNull();

    const onA2 = place(newProject(), { trackId: track(newProject(), 'A2').id });
    expect(onA2.clipIds).toEqual([]);
    const p = newProject();
    const mirrored = place(p, { trackId: track(p, 'A2').id }).project;
    expect(spans(mirrored, 'V2')).toEqual(['0-250']);
    expect(spans(mirrored, 'A2')).toEqual(['0-250']);
  });

  it('places one stream on request, unlinked', () => {
    const { project } = place(newProject(), { streams: 'video' });
    expect(clipAt(project, 'V1').linkId).toBeNull();
    expect(spans(project, 'A1')).toEqual([]);
    expect(place(newProject(), { assetId: 'silent', streams: 'audio' }).clipIds).toEqual([]);
  });

  it('sends sound to an audio track when it is dropped on video', () => {
    expect(spans(place(newProject(), { assetId: 'music' }).project, 'A1')).toEqual(['0-1500']);
  });

  it('uses the marks and stays inside the source', () => {
    const p = place(newProject(), { sourceIn: 2, sourceOut: 3 }).project;
    expect(mediaAt(p, 'V1')).toMatchObject({ sourceIn: 2, duration: 25 });
    expect(mediaAt(place(newProject(), { sourceIn: 9, sourceOut: 99 }).project, 'V1')).toMatchObject({ sourceIn: 9, duration: 25 });
    const last = place(newProject(), { sourceIn: 50 }).project;
    expect(mediaAt(last, 'V1').duration).toBe(1);
    checkInvariants(last);
    checkInvariants(place(newProject(), { sourceIn: 5, sourceOut: 2 }).project);
  });

  it('gives images five seconds and assets shorter than a frame one frame', () => {
    expect(spans(place(newProject(), { assetId: 'still' }).project, 'V1')).toEqual(['0-125']);
    expect(spans(place(newProject(), { assetId: 'still', sourceOut: 2 }).project, 'V1')).toEqual(['0-50']);
    const blip = place(newProject(), { assetId: 'blip' }).project;
    expect(spans(blip, 'V1')).toEqual(['0-1']);
    expect(ops.trimClip(blip, { id: clipAt(blip, 'V1').id, edge: 'end', delta: 9 })).toBe(blip);
  });

  it('replaces a pair by a pair, without a new track', () => {
    const p = place(place().project, { start: 100, sourceOut: 2 }).project;
    expect(spans(p, 'V1')).toEqual(['0-100', '100-150', '150-250']);
    expect(spans(p, 'A1')).toEqual(['0-100', '100-150', '150-250']);
    expect(mediaAt(p, 'V1', 2).sourceIn).toBeCloseTo(6);
    const links = [0, 1, 2].map((i) => [clipAt(p, 'V1', i).linkId, clipAt(p, 'A1', i).linkId]);
    for (const [v, a] of links) expect(v).toBe(a);
    expect(new Set(links.flat()).size).toBe(3);
  });

  it('leaves unrelated sound alone and takes the next free track, or makes one', () => {
    let p = put(newProject(), 'music', 'A1', 0, 500);
    p = place(p).project;
    expect(spans(p, 'A1')).toEqual(['0-500']);
    expect(spans(p, 'A2')).toEqual(['0-250']);
    p = place(put(put(newProject(), 'music', 'A1', 0, 500), 'music', 'A2', 0, 500)).project;
    expect(spans(p, 'A3')).toEqual(['0-250']);
    expect(p.tracks.at(-1)!.name).toBe('A3');
  });

  it('keeps halves of a clip together with a partner that was not cut', () => {
    let p = place().project;
    p = ops.placeTitle(p, { trackId: track(p, 'V1').id, start: 100, duration: 20 }).project;
    expect(spans(p, 'V1')).toEqual(['0-100', '100-120', '120-250']);
    const link = clipAt(p, 'A1').linkId;
    expect([clipAt(p, 'V1', 0).linkId, clipAt(p, 'V1', 2).linkId]).toEqual([link, link]);
    const moved = ops.moveClips(p, { ids: [clipAt(p, 'A1').id], anchorId: clipAt(p, 'A1').id, deltaFrames: 300, trackDelta: 0 });
    expect(spans(moved, 'V1')).toEqual(['100-120', '300-400', '420-550']);
    expect(spans(moved, 'A1')).toEqual(['300-550']);
  });

  it('inserts across all unlocked tracks', () => {
    let p = put(newProject(), 'film', 'V1', 0, 100);
    p = put(put(p, 'silent', 'V2', 50, 100), 'music', 'A2', 0, 200);
    const locked = lock(p, 'A2');
    const { project } = place(locked, { start: 60, mode: 'insert', sourceOut: 1 });
    expect(spans(project, 'V1')).toEqual(['0-60', '60-85', '85-125']);
    expect(spans(project, 'A1')).toEqual(['0-60', '60-85', '85-125']);
    expect(spans(project, 'V2')).toEqual(['50-60', '85-175']);
    expect(track(project, 'A2').clips).toBe(track(locked, 'A2').clips);
    expect(clipAt(project, 'V1', 2).linkId).toBe(clipAt(project, 'A1', 2).linkId);
    expect(clipAt(project, 'V1', 2).linkId).not.toBe(clipAt(project, 'V1', 0).linkId);
    checkInvariants(project);
  });

  it('refuses locked and unknown tracks and unknown assets', () => {
    const p = lock(newProject(), 'V1');
    expect(place(p)).toEqual({ project: p, clipIds: [] });
    expect(place(p).project).toBe(p);
    expect(place(p, { trackId: 'nope' }).project).toBe(p);
    expect(place(p, { trackId: null, assetId: 'nope' }).project).toBe(p);
  });

  it('finds a free place by itself', () => {
    let p = place(newProject(), { trackId: null }).project;
    p = place(p, { trackId: null }).project;
    p = place(p, { trackId: null }).project;
    expect(['V1', 'V2', 'V3', 'A1', 'A2', 'A3'].map((name) => spans(p, name))).toEqual(Array(6).fill(['0-250']));
  });
});

describe('titles and colours', () => {
  it('puts a title above the picture', () => {
    const p = ops.placeTitle(place().project, { trackId: null, start: 10, title: { text: 'Hello' } }).project;
    expect(spans(p, 'V2')).toEqual(['10-135']);
    expect(clipAt(p, 'V2')).toMatchObject({ kind: 'title', title: { text: 'Hello', fontSize: 96 } });
    const more = ops.placeTitle(p, { trackId: null, start: 0 }).project;
    expect(more.tracks[0]!.name).toBe('V3');
    expect(spans(more, 'V3')).toEqual(['0-125']);
  });

  it('scales the title with the picture height', () => {
    const p = ops.placeTitle(ops.createProject({ height: 540, width: 960 }), { trackId: null, start: 0 }).project;
    expect(clipAt(p, 'V1')).toMatchObject({ title: { fontSize: 48 } });
  });

  it('places colour clips and overwrites', () => {
    let p = place().project;
    p = ops.placeColor(p, { trackId: track(p, 'V1').id, start: 240.4, duration: 50, color: '#112233' }).project;
    expect(spans(p, 'V1')).toEqual(['0-240', '240-290']);
    expect(clipAt(p, 'V1', 1)).toMatchObject({ kind: 'color', color: '#112233' });
    expect(spans(p, 'A1')).toEqual(['0-250']);
  });
});

describe('clipboard', () => {
  it('pastes with new ids, relative times and tracks', () => {
    let p = put(put(newProject(), 'film', 'V1', 100, 50), 'silent', 'V2', 120, 50);
    const data = ops.copyClips(p, [clipAt(p, 'V1').id, clipAt(p, 'V2').id]);
    expect(data.items).toHaveLength(3);
    const result = ops.pasteClips(p, { data, frame: 200 });
    p = ops.pasteClips(result.project, { data, frame: 300 }).project;
    expect(spans(p, 'V1')).toEqual(['100-150', '200-250', '300-350']);
    expect(spans(p, 'V2')).toEqual(['120-170', '220-270', '320-370']);
    expect(new Set(track(p, 'V1').clips.map((c) => c.linkId)).size).toBe(3);
    checkInvariants(p);
  });

  it('avoids locked tracks and makes missing ones', () => {
    const p = put(newProject(), 'silent', 'V2', 0, 50);
    const data = ops.copyClips(p, [clipAt(p, 'V2').id]);
    const pasted = ops.pasteClips(lock(p, 'V2'), { data, frame: 0 }).project;
    expect(spans(pasted, 'V3')).toEqual(['0-50']);
    expect(spans(pasted, 'V2')).toEqual(['0-50']);
  });

  it('leaves out media that this project does not have', () => {
    const p = put(newProject(), 'silent', 'V2', 0, 50);
    const data = ops.copyClips(p, [clipAt(p, 'V2').id]);
    const other = ops.createProject();
    expect(ops.pasteClips(other, { data, frame: 0 })).toEqual({ project: other, clipIds: [] });
    expect(ops.copyClips(p, ['nope'])).toEqual({ items: [] });
  });

  it('copies a transition only together with the clip before it', () => {
    let p = put(put(newProject(), 'silent', 'V1', 0, 50), 'silent', 'V1', 50, 50);
    p = ops.setTransition(p, clipAt(p, 'V1', 1).id, { type: 'zoom', duration: 10 });
    const both = track(p, 'V1').clips.map((c) => c.id);
    expect(ops.copyClips(p, both).items.map((i) => i.clip.transitionIn?.duration)).toEqual([undefined, 10]);
    expect(ops.copyClips(p, [both[1]!]).items[0]!.clip.transitionIn).toBeNull();
  });
});

