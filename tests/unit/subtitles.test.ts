import { describe, expect, it } from 'vitest';
import { contentEnd, evaluateScene, projectDuration } from '../../src/core/evaluate';
import { ops } from '../../src/core/ops';
import { snapPoints } from '../../src/core/snap';
import { createStore } from '../../src/core/store';
import { isTooFast, readingSpeed, SUBTITLES, subtitleAt } from '../../src/core/subtitles';
import type { Id, Project } from '../../src/core/types';
import { validateProject } from '../../src/persist/validate';
import { checkInvariants, clipAt, deepFreeze, lock, newProject, put, spans, track } from './helpers';

/** Subtitles given as [start, end, text]. */
const withSubtitles = (p: Project, ...items: [number, number, string?][]): Project => {
  const { project, count } = ops.addSubtitles(p, {
    items: items.map(([start, end, text], i) => ({ start, duration: end - start, text: text ?? `s${i}` })), replace: true,
  });
  expect(count).toBe(items.length);
  return deepFreeze(project);
};
const shown = (p: Project): string[] => {
  checkInvariants(p);
  return p.subtitles!.items.map((s) => `${s.start}-${s.start + s.duration} ${s.text}`);
};
const idOf = (p: Project, index: number): Id => p.subtitles!.items[index]!.id;
const lockAll = (p: Project): Project => deepFreeze(ops.setSubtitleTrack(p, { locked: true }));

describe('subtitles', () => {
  it('a new project has none, and the first one makes the track', () => {
    const p = newProject();
    expect(p.subtitles).toBeUndefined();
    const { project, id } = ops.addSubtitle(p, { start: 10, text: 'Hello' });
    expect(shown(project)).toEqual(['10-85 Hello']);
    expect(project.subtitles!.items[0]!.id).toBe(id);
    expect(project.subtitles!.style).toMatchObject({ position: 'bottom', fontSize: 54, align: 'center' });
  });

  it('a new one stops at the next, and is not made on top of another', () => {
    const p = withSubtitles(newProject(), [50, 100]);
    expect(shown(ops.addSubtitle(p, { start: 20, text: 'a' }).project)).toEqual(['20-50 a', '50-100 s0']);
    expect(shown(ops.addSubtitle(p, { start: 100, duration: 5, text: 'a' }).project)).toEqual(['50-100 s0', '100-105 a']);
    for (const start of [50, 99]) expect(ops.addSubtitle(p, { start })).toEqual({ project: p, id: null });
    expect(ops.addSubtitle(p, { start: 1e9 }).id).toBeNull();
  });

  it('many at once: overlaps are shortened, those that begin together are joined, and existing ones keep their place', () => {
    const items = [
      { start: 40, duration: 30, text: 'c' }, { start: 0, duration: 50, text: 'a' }, { start: 10, duration: 10, text: 'b' },
      { start: 40, duration: 10, text: 'd' },
    ];
    expect(shown(ops.addSubtitles(newProject(), { items, replace: false }).project)).toEqual(['0-10 a', '10-20 b', '40-70 c\nd']);
    const p = withSubtitles(newProject(), [5, 45, 'old']);
    const added = ops.addSubtitles(p, { items, replace: false });
    expect(added.count).toBe(2);
    expect(shown(added.project)).toEqual(['0-5 a', '5-45 old', '45-70 c\nd']);
    expect(shown(ops.addSubtitles(p, { items, replace: true }).project)).toHaveLength(3);
  });

  it('text loses control characters and strange line ends', () => {
    const p = withSubtitles(newProject(), [0, 10, 'a\r\nb\rc\u2028d\0\x07\te']);
    expect(p.subtitles!.items[0]!.text).toBe('a\nb\nc\nd\te');
    expect(ops.setSubtitleText(p, idOf(p, 0), 'a\r\nb\nc\nd\te')).toBe(p);
    expect(ops.setSubtitleText(p, idOf(p, 0), 'x'.repeat(5000)).subtitles!.items[0]!.text).toHaveLength(2000);
    expect(ops.setSubtitleText(p, idOf(p, 0), `${'x'.repeat(1999)}😀`).subtitles!.items[0]!.text).toHaveLength(1999);
  });

  it('trims up to the neighbour and keeps one frame', () => {
    const p = withSubtitles(newProject(), [10, 20], [30, 40], [60, 70]);
    const trim = (edge: 'start' | 'end', delta: number) => shown(ops.trimSubtitle(p, { id: idOf(p, 1), edge, delta }))[1];
    expect(trim('start', -100)).toBe('20-40 s1');
    expect(trim('start', 100)).toBe('39-40 s1');
    expect(trim('end', 100)).toBe('30-60 s1');
    expect(trim('end', -100)).toBe('30-31 s1');
    expect(ops.trimSubtitle(p, { id: idOf(p, 1), edge: 'end', delta: 0 })).toBe(p);
  });

  it('moves to the nearest free place, never over another', () => {
    const p = withSubtitles(newProject(), [0, 10], [20, 30], [60, 70]);
    const move = (index: number, deltaFrames: number) =>
      shown(ops.moveClips(p, { ids: [idOf(p, index)], anchorId: idOf(p, index), deltaFrames, trackDelta: 1 }));
    expect(move(0, 13)).toEqual(['10-20 s0', '20-30 s1', '60-70 s2']);
    expect(move(0, 21)).toEqual(['20-30 s1', '30-40 s0', '60-70 s2']);
    expect(move(0, 100)).toEqual(['20-30 s1', '60-70 s2', '100-110 s0']);
    expect(move(2, -100)).toEqual(['0-10 s0', '10-20 s2', '20-30 s1']);
    expect(move(1, -100)).toEqual(['0-10 s0', '10-20 s1', '60-70 s2']);
  });

  it('moves together with clips by one amount', () => {
    const p = withSubtitles(put(newProject(), 'film', 'V1', 20, 30), [25, 35], [80, 90]);
    const ids = [clipAt(p, 'V1').id, idOf(p, 0)];
    const moved = ops.moveClips(p, { ids, anchorId: ids[0]!, deltaFrames: 50, trackDelta: 0 });
    // 75-85 is not free; 70-80 is nearest.
    expect(shown(moved)).toEqual(['70-80 s0', '80-90 s1']);
    expect(spans(moved, 'V1')).toEqual(['65-95']);
  });

  it('splits with the same text and joins to one, also over a gap', () => {
    const p = withSubtitles(newProject(), [0, 10, 'a'], [20, 30, 'b']);
    const split = ops.splitAt(p, { frame: 4, ids: [idOf(p, 0)] });
    expect(shown(split)).toEqual(['0-4 a', '4-10 a', '20-30 b']);
    expect(shown(ops.joinSubtitles(split, idOf(split, 0)))).toEqual(['0-10 a', '20-30 b']);
    expect(shown(ops.joinSubtitles(p, idOf(p, 0)))).toEqual(['0-30 a\nb']);
    expect(ops.joinSubtitles(p, idOf(p, 1))).toBe(p);
    expect(ops.splitAt(p, { frame: 0, ids: [idOf(p, 0)] })).toBe(p);
    expect(ops.splitAt(p, { frame: 5 })).toBe(p);
  });

  it('a locked track changes only with the frame rate', () => {
    const p = lockAll(withSubtitles(put(newProject(), 'film', 'V1', 0, 100), [0, 10], [20, 30]));
    const id = idOf(p, 1);
    expect(ops.setSubtitleText(p, id, 'x')).toBe(p);
    expect(ops.trimSubtitle(p, { id, edge: 'end', delta: 5 })).toBe(p);
    expect(ops.joinSubtitles(p, idOf(p, 0))).toBe(p);
    expect(ops.deleteClips(p, { ids: [id] })).toBe(p);
    expect(ops.moveClips(p, { ids: [id], anchorId: id, deltaFrames: 5, trackDelta: 0 })).toBe(p);
    expect(ops.addSubtitle(p, { start: 50 }).project).toBe(p);
    expect(ops.addSubtitles(p, { items: [{ start: 50, duration: 5, text: 'x' }], replace: true }).project).toBe(p);
    expect(ops.insertSpace(p, { frame: 0, delta: 5 }).subtitles).toBe(p.subtitles);
    const faster = ops.setSettings(p, { fps: { num: 50, den: 1 } });
    expect(shown(faster)).toEqual(['0-20 s0', '40-60 s1']);
  });

  it('a lower frame rate leaves every one at least a frame', () => {
    const p = ops.setSettings(withSubtitles(newProject(), [0, 1], [1, 2], [2, 3], [30, 40]), { fps: { num: 5, den: 1 } });
    expect(shown(p)).toEqual(['0-1 s0', '1-2 s1', '2-3 s2', '6-8 s3']);
  });

  it('keep their look in a frame of another size, there and back again', () => {
    const sized = (p: Project, width: number, height: number) => ops.setSettings(p, { width, height });
    const p = withSubtitles(newProject(), [0, 10]);
    const small = sized(p, 640, 360);
    expect(small.subtitles!.style).toMatchObject({ fontSize: 18, outlineWidth: 1, margin: 20, sideMargin: 51 });
    expect(sized(small, 1920, 1080)).toEqual(p);
    expect(sized(p, 1080, 1920).subtitles!.style).toMatchObject({ fontSize: 54, sideMargin: 86 });
    const own = ops.setSubtitleStyle(p, { fontSize: 80, margin: 0, color: '#ffff00' });
    expect(sized(lockAll(own), 3840, 2160).subtitles!.style).toMatchObject({ fontSize: 160, outlineWidth: 8, margin: 0, color: '#ffff00' });
    const extreme = sized(sized(own, 1, 1), 16384, 16384);
    expect(validateProject(JSON.parse(JSON.stringify(extreme)))).toEqual(extreme);
    // Together with the frame rate, as when the first clip sets up the project.
    const both = ops.setSettings(p, { width: 640, height: 360, fps: { num: 50, den: 1 } });
    expect(shown(both)).toEqual(['0-20 s0']);
    expect(both.subtitles!.style.fontSize).toBe(18);
    expect(ops.setSettings(p, { background: '#123456' }).subtitles).toBe(p.subtitles);
  });

  it('copies and pastes with and without clips', () => {
    const p = withSubtitles(put(newProject(), 'film', 'V1', 100, 50), [110, 120, 'a'], [130, 140, 'b']);
    const alone = ops.pasteClips(p, { data: ops.copyClips(p, [idOf(p, 0)]), frame: 115 });
    expect(shown(alone.project)).toEqual(['110-120 a', '120-130 a', '130-140 b']);
    expect(alone.clipIds).toHaveLength(1);
    const both = ops.pasteClips(p, { data: ops.copyClips(p, [clipAt(p, 'V1').id, idOf(p, 0), idOf(p, 1)]), frame: 200 });
    expect(shown(both.project)).toEqual(['110-120 a', '130-140 b', '210-220 a', '230-240 b']);
    expect(ops.copyClips(p, [clipAt(p, 'V1').id])).not.toHaveProperty('subtitles');
  });
});

describe('subtitles go along with the film', () => {
  const film = () => withSubtitles(
    put(put(put(newProject(), 'silent', 'V1', 0, 100), 'silent', 'V1', 100, 50), 'silent', 'V1', 150, 100),
    [80, 110, 'a'], [115, 130, 'b'], [140, 160, 'c'], [200, 220, 'd'],
  );

  it('ripple delete takes out what was shown with the clip', () => {
    const p = film();
    const rippled = ops.deleteClips(p, { ids: [clipAt(p, 'V1', 1).id], ripple: true });
    expect(shown(rippled)).toEqual(['80-100 a', '100-110 c', '150-170 d']);
    expect(shown(ops.deleteClips(p, { ids: [clipAt(p, 'V1', 1).id] }))).toEqual(shown(p));
  });

  it('a ripple on a track above leaves them, and so does a locked subtitle track', () => {
    const p = put(put(film(), 'silent', 'V2', 0, 20), 'silent', 'V2', 100, 20);
    const above = ops.deleteClips(p, { ids: [clipAt(p, 'V2').id], ripple: true });
    expect(spans(above, 'V2')).toEqual(['80-100']);
    expect(shown(above)).toEqual(shown(p));
    const locked = lockAll(p);
    expect(shown(ops.deleteClips(locked, { ids: [clipAt(p, 'V1').id], ripple: true }))).toEqual(shown(p));
  });

  it('without a picture they follow the sound', () => {
    const p = withSubtitles(put(put(newProject(), 'music', 'A1', 0, 50), 'music', 'A1', 50, 50), [60, 70]);
    expect(shown(ops.deleteClips(p, { ids: [clipAt(p, 'A1').id], ripple: true }))).toEqual(['10-20 s0']);
  });

  it('ripple trims', () => {
    const p = film();
    const id = clipAt(p, 'V1', 1).id;
    const trim = (edge: 'start' | 'end', delta: number) => shown(ops.trimClip(p, { id, edge, delta, ripple: true }));
    expect(trim('end', -20)).toEqual(['80-110 a', '115-130 b', '130-140 c', '180-200 d']);
    expect(trim('end', 20)).toEqual(['80-110 a', '115-130 b', '140-180 c', '220-240 d']);
    expect(trim('start', 20)).toEqual(['80-100 a', '100-110 b', '120-140 c', '180-200 d']);
  });

  it('closing a gap takes the time out', () => {
    const p = withSubtitles(put(put(newProject(), 'silent', 'V1', 0, 50), 'silent', 'V1', 80, 50), [60, 70, 'in the gap'], [90, 100]);
    expect(shown(ops.closeGap(p, { trackId: track(p, 'V1').id, frame: 60 }))).toEqual(['60-70 s1']);
  });

  it('insert mode makes room, and divides one that is on screen there', () => {
    const p = film();
    const { project } = ops.placeAsset(p, { assetId: 'still', trackId: track(p, 'V1').id, start: 90, mode: 'insert', sourceOut: 2 });
    expect(shown(project)).toEqual(['80-90 a', '140-160 a', '165-180 b', '190-210 c', '250-270 d']);
  });

  it('a freeze frame holds the one on screen there and moves the later ones', () => {
    const p = withSubtitles(put(newProject(), 'silent', 'V1', 0, 100), [0, 10], [30, 50], [50, 60]);
    const freeze = (q: Project) => ops.freezeFrame(q, { id: clipAt(q, 'V1', 0).id, frame: 40, duration: 25 }).project;
    expect(shown(freeze(p))).toEqual(['0-10 s0', '30-75 s1', '75-85 s2']);
    expect(shown(freeze(lockAll(p)))).toEqual(['0-10 s0', '30-50 s1', '50-60 s2']);
  });

  it('the spacer moves them with all tracks, alone, or not at all', () => {
    const p = film();
    const space = (delta: number, trackId?: Id) => shown(ops.insertSpace(p, { frame: 150, delta, trackId }));
    expect(space(10)).toEqual(['80-110 a', '115-130 b', '140-160 c', '210-230 d']);
    expect(space(10, SUBTITLES)).toEqual(['80-110 a', '115-130 b', '140-160 c', '210-230 d']);
    expect(space(-500, SUBTITLES)).toEqual(['80-110 a', '115-130 b', '140-160 c', '160-180 d']);
    expect(space(10, track(p, 'V1').id)).toEqual(shown(p));
    const later = withSubtitles(put(newProject(), 'silent', 'V1', 100, 50), [70, 90], [110, 120]);
    // The clip has room for a hundred frames, the subtitle for twenty.
    const pulled = ops.insertSpace(later, { frame: 100, delta: -500 });
    expect(shown(pulled)).toEqual(['70-90 s0', '90-100 s1']);
    expect(spans(pulled, 'V1')).toEqual(['80-130']);
    expect(spans(ops.insertSpace(lock(later, 'V1'), { frame: 100, delta: -500 }), 'V1')).toEqual(['100-150']);
  });
});

describe('what the rest sees of subtitles', () => {
  it('they are drawn on top, up to their last frame, and do not make the film longer', () => {
    const p = withSubtitles(put(newProject(), 'silent', 'V2', 0, 40), [10, 20, 'a'], [20, 100, ' ']);
    const top = (project: Project, frame: number) => {
      const node = evaluateScene(project, frame).nodes.at(-1);
      return node?.kind === 'layer' ? node.layer.content.kind : null;
    };
    expect([9, 10, 19, 20].map((f) => top(p, f))).toEqual(['media', 'subtitle', 'subtitle', 'media']);
    expect(top(ops.setSubtitleTrack(p, { hidden: true }), 10)).toBe('media');
    expect(projectDuration(p)).toBe(40);
    expect(contentEnd(p)).toBe(100);
    expect(subtitleAt(p.subtitles!.items, 9)).toBeNull();
  });

  it('snapping knows their edges', () => {
    const p = withSubtitles(newProject(), [10, 20], [30, 40]);
    expect(snapPoints(p)).toEqual([0, 10, 20, 30, 40]);
    expect(snapPoints(p, { excludeClipIds: [idOf(p, 0)] })).toEqual([0, 30, 40]);
  });

  it('a selection keeps them until they are gone, and every edit can be undone', () => {
    const store = createStore(withSubtitles(newProject(), [10, 20], [30, 40]));
    const before = store.getState().project;
    const [a, b] = [idOf(before, 0), idOf(before, 1)];
    store.set({ selection: [a, b] });
    store.edit('Delete', (p) => ops.deleteClips(p, { ids: [a] }));
    expect(store.getState().selection).toEqual([b]);
    store.undo();
    expect(store.getState().project).toBe(before);
  });

  it('reading speed counts signs, and wide ones double', () => {
    const fps = { num: 25, den: 1 };
    const speed = (text: string, duration = 25) => readingSpeed({ start: 0, duration, text }, fps);
    expect(speed('Twenty\nletters')).toBe(14);
    expect(speed('字幕')).toBe(4);
    expect(speed('e\u0301')).toBe(1);
    expect(isTooFast({ start: 0, duration: 25, text: 'x'.repeat(20) }, fps)).toBe(false);
    expect(isTooFast({ start: 0, duration: 25, text: 'x'.repeat(21) }, fps)).toBe(true);
  });
});

describe('subtitles in project files', () => {
  const saved = () => JSON.parse(JSON.stringify(withSubtitles(newProject(), [10, 20], [30, 40])));

  it('come back as they were, and files without them stay without', () => {
    const p = saved();
    expect(validateProject(p)).toEqual(p);
    expect(validateProject(JSON.parse(JSON.stringify(newProject())))).not.toHaveProperty('subtitles');
  });

  it.each([
    ['overlap', (s: Project) => { s.subtitles!.items[1]!.start = 15; }],
    ['order', (s: Project) => { s.subtitles!.items.reverse(); }],
    ['an id twice', (s: Project) => { s.subtitles!.items[1]!.id = s.subtitles!.items[0]!.id; }],
    ['no length', (s: Project) => { s.subtitles!.items[0]!.duration = 0; }],
    ['half a frame', (s: Project) => { s.subtitles!.items[0]!.start = 0.5; }],
    ['text that is no text', (s: Project) => { (s.subtitles!.items[0] as { text: unknown }).text = { a: 1 }; }],
    ['a colour that is none', (s: Project) => { s.subtitles!.style.color = 'url(x)'; }],
    ['an unknown position', (s: Project) => { (s.subtitles!.style as { position: string }).position = 'left'; }],
    ['a margin that is no number', (s: Project) => { (s.subtitles!.style as { margin: unknown }).margin = null; }],
    ['no style', (s: Project) => { delete (s.subtitles as { style?: unknown }).style; }],
    ['null', (s: Project) => { (s as { subtitles: unknown }).subtitles = null; }],
  ])('refuses %s', (_, damage) => {
    const p = saved();
    damage(p);
    expect(() => validateProject(p)).toThrow(/not a valid project file/);
  });

  it('cuts text that is far too long and drops unknown fields', () => {
    const p = saved();
    p.subtitles.items[0].text = 'x'.repeat(1e6);
    p.subtitles.items[0].extra = 1;
    const read = validateProject(p);
    expect(read.subtitles!.items[0]!.text).toHaveLength(2000);
    expect(read.subtitles!.items[0]).not.toHaveProperty('extra');
  });
});
