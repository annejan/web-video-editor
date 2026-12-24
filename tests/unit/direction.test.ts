import { describe, expect, it } from 'vitest';
import { evaluateAudio, evaluateScene } from '../../src/core/evaluate';
import { freezableAt, ops, sourceRange } from '../../src/core/ops';
import { fpsValue } from '../../src/core/time';
import type { Project } from '../../src/core/types';
import { damagedParts } from '../../src/export/damage';
import { fromFile, toFile } from '../../src/persist/files';
import { layersOf, streamKeys, upcomingStreams } from '../../src/playback/cuts';
import { checkInvariants, clipAt, lock, mediaAt, newProject, put, spans, track } from './helpers';

/** The number of the picture in the file that each frame of the timeline shows: the outgoing/the incoming one. */
function pictures(p: Project, from = 0, to = 400): string[] {
  const rate = fpsValue(p.settings.fps);
  return Array.from({ length: to - from }, (_, i) => layersOf(evaluateScene(p, from + i).nodes)
    .map(({ content }) => (content.kind === 'media' ? Math.floor(content.sourceTime * rate + 1e-6) : '-')).join('/'));
}

const run = (first: number, count: number, step: number): string[] => Array.from({ length: count }, (_, i) => String(first + i * step));
const reverse = (p: Project, name = 'V1', index = 0): Project => ops.setReversed(p, { id: clipAt(p, name, index).id, reversed: true });

/** Frames 100 to 150 of the timeline show the pictures 109 to 60, with their sound. */
const start = (): Project => reverse(put(newProject(), 'film', 'V1', 100, 50, 60));

/** Without what is lost in adding fractions. */
const rounded = (p: Project): unknown => JSON.parse(JSON.stringify(p, (_, v: unknown) => (typeof v === 'number' ? Math.round(v * 1e9) / 1e9 : v)));

describe('reversed clips', () => {
  it('show the same pictures in the other order, and get back what they were', () => {
    const forwards = put(newProject(), 'film', 'V1', 100, 50, 60);
    expect(pictures(forwards, 100, 150)).toEqual(run(60, 50, 1));
    const p = reverse(forwards);
    checkInvariants(p);
    expect(pictures(p, 100, 150)).toEqual(run(109, 50, -1));
    expect(evaluateAudio(p)[0]).toMatchObject({ reversed: true, sourceIn: 110 / 25 });
    expect(reverse(p)).toBe(p);
    expect(rounded(ops.setReversed(p, { id: clipAt(p, 'A1').id, reversed: false }))).toEqual(rounded(forwards));
  });

  it('keep their pictures in place when an edge is trimmed, to the ends of the file and no further', () => {
    const p = start();
    const { id } = clipAt(p, 'V1');
    const shorter = ops.trimClip(ops.trimClip(p, { id, edge: 'start', delta: 7 }), { id, edge: 'end', delta: -9 });
    expect(pictures(shorter, 107, 141)).toEqual(run(102, 34, -1));
    expect(spans(shorter, 'A1')).toEqual(['107-141']);
    expect(pictures(ops.trimClip(p, { id, edge: 'start', delta: 7, ripple: true }), 100, 143)).toEqual(run(102, 43, -1));
    // The file has 250 pictures: 60 before the last one shown, 140 after the first one. There are only 100 frames.
    const longest = ops.trimClip(ops.trimClip(p, { id, edge: 'end', delta: 999 }), { id, edge: 'start', delta: -999 });
    expect(spans(longest, 'V1')).toEqual(['0-210']);
    expect(pictures(longest, 0, 210)).toEqual(run(209, 210, -1));
    const all = ops.trimClip(ops.moveClips(p, { ids: [id], anchorId: id, deltaFrames: 200, trackDelta: 0 }), { id, edge: 'start', delta: -999 });
    expect(spans(all, 'V1')).toEqual(['160-350']);
    checkInvariants(all);
  });

  it('show later ones of their own pictures when slipped, within the file', () => {
    const p = start();
    const { id } = clipAt(p, 'A1');
    expect(pictures(ops.slipClip(p, { id, delta: 5 }), 100, 150)).toEqual(run(104, 50, -1));
    expect(pictures(ops.slipClip(p, { id, delta: 999 }), 100, 150)).toEqual(run(49, 50, -1));
    expect(pictures(ops.slipClip(p, { id, delta: -999 }), 100, 150)).toEqual(run(249, 50, -1));
  });

  it('go on after a split and a paste, with one decoder', () => {
    const p = ops.splitAt(start(), { frame: 120 });
    checkInvariants(p);
    expect(pictures(p, 100, 150)).toEqual(run(109, 50, -1));
    expect(streamKeys(p).get(clipAt(p, 'V1', 1).id)).toBe(clipAt(p, 'V1').id);
    const data = ops.copyClips(p, [clipAt(p, 'V1', 1).id]);
    expect(pictures(ops.pasteClips(p, { data, frame: 200 }).project, 200, 230)).toEqual(run(89, 30, -1));
    // The other half turned round is a new start.
    expect(streamKeys(ops.setReversed(p, { id: clipAt(p, 'V1', 1).id, reversed: false })).size).toBe(0);
  });

  it('play on under a transition, in their own direction', () => {
    let p = ops.splitAt(start(), { frame: 120 });
    p = ops.setTransition(p, clipAt(p, 'V1', 1).id, { type: 'crossfade', duration: 4 });
    expect(pictures(p, 119, 125)).toEqual(['90', '89/89', '88/88', '87/87', '86/86', '85']);
    const back = ops.setReversed(p, { id: clipAt(p, 'V1', 1).id, reversed: false });
    expect(pictures(back, 119, 125)).toEqual(['90', '89/60', '88/61', '87/62', '86/63', '64']);
  });

  it('keep fades, keyframes and effects where they are on the timeline', () => {
    let p = put(newProject(), 'film', 'V1', 100, 50, 60);
    p = ops.updateClip(p, clipAt(p, 'V1').id, (c) => ({
      ...c, fadeIn: 5, fadeOut: 8, transform: { ...c.transform, x: { value: 0, keyframes: [{ frame: 10, value: 3, easing: 'linear' }] } },
    }));
    p = ops.addEffect(p, clipAt(p, 'V1').id, 'blur');
    const { fadeIn, fadeOut, transform, effects } = clipAt(p, 'V1');
    expect(clipAt(reverse(p), 'V1')).toMatchObject({ fadeIn, fadeOut, transform, effects, start: 100, duration: 50 });
  });

  it('change speed from their first picture on, and never beyond the start of the file', () => {
    const p = start();
    const { id } = clipAt(p, 'V1');
    const fast = ops.setSpeed(p, { id, speed: 2 });
    expect(pictures(fast, 100, 125)).toEqual(run(108, 25, -2));
    const slow = ops.setSpeed(p, { id, speed: 0.5 });
    expect(pictures(slow, 100, 200)).toEqual(Array.from({ length: 100 }, (_, i) => String(109 - Math.floor(i / 2))));
    for (const q of [fast, slow]) checkInvariants(q);
    const { from, to } = sourceRange(mediaAt(fast, 'V1'), p.settings.fps);
    expect([from, to].map((t) => Math.round(t * 25))).toEqual([60, 110]);
  });

  it('stay in time with a partner that starts and ends elsewhere', () => {
    // Without the link the sound loses its first ten frames.
    let p = put(newProject(), 'film', 'V1', 100, 50, 60);
    const [video, sound] = [clipAt(p, 'V1').id, clipAt(p, 'A1').id];
    p = ops.linkClips(ops.trimClip(ops.unlinkClips(p, [video]), { id: sound, edge: 'start', delta: 10 }), [video, sound]);
    const q = reverse(p);
    expect([spans(q, 'V1'), spans(q, 'A1')]).toEqual([['100-150'], ['100-140']]);
    const heard = evaluateAudio(q)[0]!;
    expect(heard.sourceIn).toBeCloseTo(110 / 25, 6);
    expect(rounded(ops.setReversed(q, { id: sound, reversed: false }))).toEqual(rounded(p));
    // With something in the way, or a locked partner, nothing changes at all.
    const full = put(q, 'music', 'A1', 140, 10);
    expect(ops.setReversed(full, { id: video, reversed: false })).toBe(full);
    const locked = lock(p, 'A1');
    expect(reverse(locked)).toBe(locked);
  });

  it('are not made of stills, titles and colours', () => {
    let p = put(newProject(), 'still', 'V1', 0, 50);
    p = ops.placeColor(p, { trackId: null, start: 100 }).project;
    for (const clip of p.tracks.flatMap((t) => t.clips)) expect(ops.setReversed(p, { id: clip.id, reversed: true })).toBe(p);
  });

  it('know which of their frames need a damaged part of the file', () => {
    const p = start();
    const parts = (stream: 'picture' | 'sound') => damagedParts(p, 0, 999, { video: {}, audio: {} } as never, {
      damage: () => [{ stream, from: 80 / 25, to: 90 / 25 }],
    }).map((d) => [d.from, d.to]);
    // Pictures 89 down to 80.
    expect(parts('picture')).toEqual([[120, 130]]);
    expect(parts('sound')).toEqual([[120, 130]]);
  });
});

describe('freeze frames', () => {
  const freeze = (p: Project, frame: number, duration?: number): Project => {
    const result = ops.freezeFrame(p, { id: clipAt(p, 'V1').id, frame, ...(duration && { duration }) });
    checkInvariants(result.project);
    return result.project;
  };

  it('hold the picture under the playhead for two seconds and move all that follows', () => {
    let p = put(newProject(), 'film', 'V1', 0, 100);
    p = put(put(p, 'silent', 'V1', 100, 20), 'music', 'A2', 10, 100);
    const { project: q, clipIds } = ops.freezeFrame(p, { id: clipAt(p, 'V1').id, frame: 40 });
    checkInvariants(q);
    expect(clipIds).toEqual([clipAt(q, 'V1', 1).id]);
    expect(spans(q, 'V1')).toEqual(['0-40', '40-90', '90-150', '150-170']);
    expect([spans(q, 'A1'), spans(q, 'A2')]).toEqual([['0-40', '90-150'], ['10-40', '90-160']]);
    expect(pictures(q, 0, 150)).toEqual([...run(0, 40, 1), ...run(40, 50, 0), ...run(40, 60, 1)]);
    // One decoder for all three parts, that waits during the freeze frame.
    expect(new Set([1, 2].map((i) => streamKeys(q).get(clipAt(q, 'V1', i).id)))).toEqual(new Set([clipAt(q, 'V1').id]));
    expect(mediaAt(q, 'V1', 1)).toMatchObject({ frozen: true, speed: 1, linkId: null });
  });

  it('are taken from reversed clips as well', () => {
    const q = freeze(start(), 120, 10);
    expect(pictures(q, 100, 160)).toEqual([...run(109, 20, -1), ...run(89, 10, 0), ...run(89, 30, -1)]);
    // The part after it is opened beforehand.
    expect(upcomingStreams(q, 121, 20).map((s) => s.step)).toEqual([-1 / 25]);
  });

  it('come before the first picture or after the last one, and take over how the clip appears and goes', () => {
    let p = put(newProject(), 'film', 'V1', 100, 50, 60);
    p = ops.updateClip(p, clipAt(p, 'V1').id, (c) => ({ ...c, fadeIn: 5, fadeOut: 8 }));
    const first = freeze(p, 100);
    expect(pictures(first, 100, 200)).toEqual([...run(60, 50, 0), ...run(60, 50, 1)]);
    expect(track(first, 'V1').clips.map((c) => [c.fadeIn, c.fadeOut])).toEqual([[5, 0], [0, 8]]);
    const last = freeze(p, 150);
    expect(pictures(last, 100, 200)).toEqual([...run(60, 50, 1), ...run(109, 50, 0)]);
    expect(track(last, 'V1').clips.map((c) => [c.fadeIn, c.fadeOut])).toEqual([[5, 0], [0, 8]]);
  });

  it('stand still in their properties, at the values of that moment', () => {
    let p = put(newProject(), 'film', 'V1', 0, 100);
    p = ops.updateClip(p, clipAt(p, 'V1').id, (c) => ({
      ...c, transform: { ...c.transform, x: { value: 0, keyframes: [{ frame: 0, value: 0, easing: 'linear' }, { frame: 80, value: 160, easing: 'linear' }] } },
    }));
    expect(clipAt(freeze(p, 40), 'V1', 1).transform.x).toEqual({ value: 80, keyframes: [] });
  });

  it('can have any length, stay the same when split or trimmed, and make no sound', () => {
    const p = freeze(put(newProject(), 'film', 'V1', 0, 100), 40, 10);
    const { id } = clipAt(p, 'V1', 1);
    const long = ops.trimClip(p, { id, edge: 'end', delta: 5000, ripple: true });
    expect(spans(long, 'V1')[1]).toBe('40-5050');
    expect(pictures(ops.trimClip(p, { id, edge: 'start', delta: 4 }), 44, 50)).toEqual(run(40, 6, 0));
    expect(pictures(ops.splitAt(p, { frame: 45 }), 40, 50)).toEqual(run(40, 10, 0));
    expect(ops.setSpeed(p, { id, speed: 2 })).toBe(p);
    expect(evaluateAudio(p).map((s) => [s.start, s.end])).toEqual([[0, 1.6], [2, 4.4]]);
  });

  it('leave locked tracks alone and need a moving picture', () => {
    const p = lock(put(put(newProject(), 'film', 'V1', 0, 100), 'music', 'A2', 10, 100), 'A2');
    const { id } = clipAt(p, 'V1');
    expect(spans(freeze(p, 40), 'A2')).toEqual(['10-110']);
    expect(freezableAt(p, 40)).toBe(id);
    expect(freezableAt(p, 100)).toBeNull();
    expect(freezableAt(lock(p, 'V1'), 40)).toBeNull();
    for (const frame of [-1, 101, NaN]) expect(ops.freezeFrame(p, { id, frame }).project).toBe(p);
    expect(ops.freezeFrame(p, { id: clipAt(p, 'A1').id, frame: 40 }).clipIds).toEqual([]);
    const covered = put(p, 'silent', 'V2', 30, 30);
    expect(freezableAt(covered, 40)).toBe(clipAt(covered, 'V2').id);
    expect(freezableAt(covered, 40, [clipAt(covered, 'A1').id])).toBe(id);
  });
});

describe('project files with a direction', () => {
  const read = (p: unknown) => fromFile(new File([JSON.stringify(p)], 'x.vidr.json'));
  const changed = (p: Project, name: string, change: object, assetId = 'film') => {
    const copy = JSON.parse(JSON.stringify(p)) as Project;
    Object.assign(copy.tracks.find((t) => t.name === name)!.clips.find((c) => c.kind === 'media' && c.assetId === assetId)!, change);
    return copy;
  };

  it('keep it, and are the same as before without it', async () => {
    const p = ops.freezeFrame(start(), { id: clipAt(start(), 'V1').id, frame: 120 }).project;
    expect(await fromFile(toFile(p))).toEqual(p);
    const q = start();
    const frozen = ops.freezeFrame(q, { id: clipAt(q, 'V1').id, frame: 120 }).project;
    expect(await fromFile(toFile(frozen))).toEqual(frozen);
    const old = put(newProject(), 'film', 'V1', 0, 50);
    const [clip] = track(await read(old), 'V1').clips;
    expect(clip).not.toHaveProperty('reversed');
    expect(clip).not.toHaveProperty('frozen');
  });

  it('are refused or put right when it makes no sense', async () => {
    const p = put(put(newProject(), 'film', 'V1', 0, 50), 'still', 'V1', 100, 50);
    await expect(read(changed(p, 'V1', { reversed: 'yes' }))).rejects.toThrow('reversed');
    await expect(read(changed(p, 'V1', { frozen: 1 }))).rejects.toThrow('frozen');
    await expect(read(changed(p, 'A1', { frozen: true }))).rejects.toThrow('freeze frame on an audio track');
    expect(clipAt(await read(changed(p, 'V1', { reversed: true, frozen: true })), 'V1')).toMatchObject({ frozen: true });
    expect(clipAt(await read(changed(p, 'V1', { reversed: true, frozen: true })), 'V1')).not.toHaveProperty('reversed');
    expect(clipAt(await read(changed(p, 'V1', { reversed: true }, 'still')), 'V1', 1)).not.toHaveProperty('reversed');
    // A place in the source where there is nothing gives no picture that does not exist.
    const beyond = await read(changed(p, 'V1', { reversed: true, sourceIn: 1e6 }));
    expect(pictures(beyond, 0, 1)).toEqual(['250']);
  });
});
