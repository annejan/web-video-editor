/** The subtitle track. Its items are sorted, never overlap, and give way to each other instead of overwriting. */
import type { Ops } from '../contracts';
import { newId } from '../factory';
import { createSubtitleTrack, DEFAULT_SUBTITLE_SECONDS, MAX_SUBTITLE_TEXT, subtitleAt, subtitleEnd, subtitleIndex } from '../subtitles';
import { MAX_FRAME, secondsToFrames } from '../time';
import type { Id, Project, Subtitle, SubtitleStyle, SubtitleTrack } from '../types';
import { clamp, whole } from './clip';
import { mapSubtitles } from './subtitle-time';
import { finish } from './tracks';

type NewSubtitle = Omit<Subtitle, 'id'>;

const byStart = (a: NewSubtitle, b: NewSubtitle): number => a.start - b.start;

const trackOf = (p: Project): SubtitleTrack => p.subtitles ?? createSubtitleTrack(p.settings);

/** Line ends in one form, no invisible control characters, and not longer than can be drawn. */
export function cleanText(text: string): string {
  const plain = text.replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/[\0-\x08\x0b-\x1f\x7f]/g, '');
  const cut = plain.slice(0, MAX_SUBTITLE_TEXT);
  // Not in the middle of a sign that takes two code units.
  return cut.length < plain.length ? cut.replace(/[\ud800-\udbff]$/, '') : cut;
}

function changeOne(p: Project, id: Id, fn: (s: Subtitle, index: number, items: Subtitle[]) => Subtitle): Project {
  return mapSubtitles(p, (items) => {
    const index = items.findIndex((s) => s.id === id);
    const old = items[index];
    const next = old && fn(old, index, items);
    return !next || next === old ? items : items.with(index, next);
  });
}

export const addSubtitle: Ops['addSubtitle'] = (p, a) => {
  const subtitles = trackOf(p);
  const start = Math.max(0, whole(a.start));
  const next = subtitles.items[subtitleIndex(subtitles.items, start)];
  if (subtitles.locked || (next && next.start <= start)) return { project: p, id: null };
  const wanted = Math.max(1, whole(a.duration ?? NaN, secondsToFrames(DEFAULT_SUBTITLE_SECONDS, p.settings.fps)));
  const added = { id: newId(), start, duration: Math.min(wanted, (next?.start ?? Infinity) - start), text: cleanText(a.text ?? '') };
  const project = finish(p, { ...p, subtitles: { ...subtitles, items: [...subtitles.items, added].sort(byStart) } });
  return { project, id: project === p ? null : added.id };
};

/** Sorted and apart: one that runs into the next stops there, and those that begin together become one. */
function tidy(items: readonly NewSubtitle[]): NewSubtitle[] {
  const tidied: NewSubtitle[] = [];
  for (const item of items.map((s) => ({
    start: clamp(whole(s.start), 0, MAX_FRAME), duration: Math.max(1, whole(s.duration, 1)), text: cleanText(s.text),
  })).sort(byStart)) {
    const before = tidied.at(-1);
    if (before?.start === item.start) {
      before.text = cleanText(`${before.text}\n${item.text}`);
      before.duration = Math.max(before.duration, item.duration);
      continue;
    }
    if (before) before.duration = Math.min(before.duration, item.start - before.start);
    tidied.push(item);
  }
  return tidied;
}

/** The part of the subtitle that is free: after the one it begins in, and before the next. */
function intoFreeRoom(items: readonly Subtitle[], s: NewSubtitle): NewSubtitle[] {
  const index = subtitleIndex(items, s.start);
  const there = items[index];
  const covered = there !== undefined && there.start <= s.start;
  const start = covered ? subtitleEnd(there) : s.start;
  const end = Math.min(subtitleEnd(s), items[covered ? index + 1 : index]?.start ?? Infinity);
  return end > start ? [{ ...s, start, duration: end - start }] : [];
}

/** Puts them where there is room. */
export function placeSubtitles(p: Project, items: readonly NewSubtitle[], replace: boolean): { project: Project; ids: Id[] } {
  const subtitles = trackOf(p);
  if (subtitles.locked) return { project: p, ids: [] };
  const old = replace ? [] : subtitles.items;
  const added = tidy(items).flatMap((s) => intoFreeRoom(old, s)).map((s) => ({ id: newId(), ...s }));
  if (added.length === 0) return { project: p, ids: [] };
  const project = finish(p, { ...p, subtitles: { ...subtitles, items: [...old, ...added].sort(byStart) } });
  return { project, ids: project === p ? [] : added.map((s) => s.id) };
}

export const addSubtitles: Ops['addSubtitles'] = (p, { items, replace }) => {
  const { project, ids } = placeSubtitles(p, items, replace);
  return { project, count: ids.length };
};

export const setSubtitleText: Ops['setSubtitleText'] = (p, id, text) => changeOne(p, id, (s) => {
  const next = cleanText(text);
  return next === s.text ? s : { ...s, text: next };
});

export const trimSubtitle: Ops['trimSubtitle'] = (p, { id, edge, delta }) => finish(p, changeOne(p, id, (s, index, items) => {
  const before = items[index - 1];
  const after = items[index + 1];
  const by = edge === 'start'
    ? clamp(whole(delta), (before ? subtitleEnd(before) : 0) - s.start, s.duration - 1)
    : clamp(whole(delta), 1 - s.duration, (after?.start ?? Infinity) - subtitleEnd(s));
  if (by === 0) return s;
  return edge === 'start' ? { ...s, start: s.start + by, duration: s.duration - by } : { ...s, duration: s.duration + by };
}));

export const joinSubtitles: Ops['joinSubtitles'] = (p, id) => mapSubtitles(p, (items) => {
  const index = items.findIndex((s) => s.id === id);
  const next = items[index + 1];
  const first = items[index];
  if (!first || !next) return items;
  // The parts of one that was split carry the same text.
  const texts = first.text === next.text ? [first.text] : [first.text, next.text].filter((t) => t.trim() !== '');
  return items.toSpliced(index, 2, { ...first, duration: subtitleEnd(next) - first.start, text: cleanText(texts.join('\n')) });
});

export const setSubtitleStyle: Ops['setSubtitleStyle'] = (p, patch) => {
  const subtitles = trackOf(p);
  const style: SubtitleStyle = { ...subtitles.style, ...patch };
  const same = (Object.keys(style) as (keyof SubtitleStyle)[]).every((key) => style[key] === subtitles.style[key]);
  return same ? p : { ...p, subtitles: { ...subtitles, style } };
};

export const setSubtitleTrack: Ops['setSubtitleTrack'] = (p, patch) => {
  const subtitles = trackOf(p);
  const { hidden = subtitles.hidden, locked = subtitles.locked } = patch;
  return hidden === subtitles.hidden && locked === subtitles.locked ? p : { ...p, subtitles: { ...subtitles, hidden, locked } };
};

/** The subtitles among `ids` that may be changed. */
export function freeSubtitles({ subtitles }: Project, ids: Iterable<Id>): Subtitle[] {
  if (!subtitles || subtitles.locked) return [];
  const wanted = new Set(ids);
  return subtitles.items.filter((s) => wanted.has(s.id));
}

export function splitSubtitles(p: Project, frame: number, ids: Iterable<Id>): Project {
  const chosen = new Set(ids);
  return mapSubtitles(p, (items) => {
    const s = subtitleAt(items, frame);
    if (!s || s.start === frame || !chosen.has(s.id)) return items;
    const length = frame - s.start;
    const rest = { ...s, id: newId(), start: frame, duration: s.duration - length };
    return items.toSpliced(items.indexOf(s), 1, { ...s, duration: length }, rest);
  });
}

/** Frames that two sorted rows still overlap at most when the first one shifts by `delta`, seen from either side. */
function collision(moving: readonly NewSubtitle[], others: readonly Subtitle[], delta: number, side: -1 | 1): number {
  let most = 0;
  let i = 0;
  for (const s of moving) {
    const start = s.start + delta;
    const end = start + s.duration;
    while (i < others.length && subtitleEnd(others[i]!) <= start) i++;
    for (let j = i; j < others.length && others[j]!.start < end; j++) {
      most = Math.max(most, side > 0 ? subtitleEnd(others[j]!) - start : end - others[j]!.start);
    }
  }
  return most;
}

/** The first shift from `delta` on with which they do not overlap the others; `side` tells where to look. */
function freeFrom(others: readonly Subtitle[], moving: readonly NewSubtitle[], delta: number, side: -1 | 1): number {
  for (let by = delta; ;) {
    const overlap = collision(moving, others, by, side);
    if (overlap === 0) return by;
    by += side * overlap;
  }
}

export const freeShiftRight = (others: readonly Subtitle[], moving: readonly NewSubtitle[], delta: number): number =>
  freeFrom(others, moving, delta, 1);

/** The shift nearest to `delta`, and not under `low`, with which the subtitles land between the others. */
export function freeShift(p: Project, moving: readonly Subtitle[], delta: number, low: number): number {
  if (moving.length === 0) return delta;
  const chosen = new Set(moving.map((s) => s.id));
  const others = p.subtitles!.items.filter((s) => !chosen.has(s.id));
  const left = freeFrom(others, moving, delta, -1);
  const right = freeFrom(others, moving, delta, 1);
  return left >= low && delta - left <= right - delta ? left : right;
}

export function moveSubtitles(p: Project, moving: readonly Subtitle[], delta: number): Project {
  const chosen = new Set(moving.map((s) => s.id));
  if (chosen.size === 0 || delta === 0) return p;
  return mapSubtitles(p, (items) => items.map((s) => (chosen.has(s.id) ? { ...s, start: s.start + delta } : s)).sort(byStart));
}

export function removeSubtitles(p: Project, ids: Iterable<Id>): Project {
  const doomed = new Set(ids);
  return mapSubtitles(p, (items) => (items.some((s) => doomed.has(s.id)) ? items.filter((s) => !doomed.has(s.id)) : items));
}
