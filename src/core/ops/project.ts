/** The project as a whole: settings, assets, tracks and markers. */
import type { Ops } from '../contracts';
import { createTrack, DEFAULT_MARKER_COLOR, DEFAULT_SETTINGS, newId } from '../factory';
import { retimeKeyframes } from '../animated';
import { resizeSubtitleStyle } from '../subtitles';
import { MAX_FRAME } from '../time';
import type { Marker, Project, ProjectSettings, Rational, Track, TrackKind } from '../types';
import { clamp, fitExtras, mapAnimated, whole } from './clip';
import { clipEnd, countTracks, isTooLong, locateClips } from './query';
import { rescaleSubtitles } from './subtitle-time';
import { finish, mapClips, removeClips } from './tracks';

const MAX_SIZE = 16384;
const MAX_FPS = 1000;

const divisor = (a: number, b: number): number => (b === 0 ? a : divisor(b, a % b));

function cleanFps(fps: Rational | undefined, old: Rational): Rational {
  if (!fps || !Number.isSafeInteger(fps.num) || !Number.isSafeInteger(fps.den) || fps.num < 1 || fps.den < 1) return old;
  const d = divisor(fps.num, fps.den);
  const next = { num: fps.num / d, den: fps.den / d };
  const value = next.num / next.den;
  return value < 1 || value > MAX_FPS || (next.num === old.num && next.den === old.den) ? old : next;
}

/** Takes over the values that make sense and leaves the old ones for the rest. */
function mergeSettings(old: ProjectSettings, patch: Partial<ProjectSettings>): ProjectSettings {
  const next: ProjectSettings = {
    width: clamp(whole(patch.width ?? NaN, old.width), 1, MAX_SIZE),
    height: clamp(whole(patch.height ?? NaN, old.height), 1, MAX_SIZE),
    fps: cleanFps(patch.fps, old.fps),
    sampleRate: clamp(whole(patch.sampleRate ?? NaN, old.sampleRate), 8000, 192000),
    background: patch.background !== undefined && /^#[0-9a-f]{6}$/i.test(patch.background) ? patch.background : old.background,
  };
  const same = (Object.keys(next) as (keyof ProjectSettings)[]).every((key) => next[key] === old[key]);
  return same ? old : next;
}

export const createProject: Ops['createProject'] = (settings = {}, name = 'Untitled project') => ({
  version: 1,
  id: newId(),
  name,
  settings: mergeSettings({ ...DEFAULT_SETTINGS, fps: { ...DEFAULT_SETTINGS.fps } }, settings),
  assets: {},
  tracks: [createTrack('video', 'V2'), createTrack('video', 'V1'), createTrack('audio', 'A1'), createTrack('audio', 'A2')],
  markers: [],
});

/**
 * One mapping for all cuts of the project, so that clips that touch still touch, linked clips stay equal and no clip
 * gets shorter than a frame. Where one-frame clips do not fit the new rate, later cuts are pushed on until there is room.
 */
function mapCuts(p: Project, ratio: number): Map<number, number> {
  const startsByEnd = new Map<number, number[]>();
  const cuts = new Set<number>();
  for (const { clip } of locateClips(p, () => true)) {
    cuts.add(clip.start).add(clipEnd(clip));
    startsByEnd.set(clipEnd(clip), [...(startsByEnd.get(clipEnd(clip)) ?? []), clip.start]);
  }
  const mapped = new Map<number, number>();
  let previous = 0;
  for (const cut of [...cuts].sort((a, b) => a - b)) {
    let next = Math.max(previous, Math.round(cut * ratio));
    for (const start of startsByEnd.get(cut) ?? []) next = Math.max(next, mapped.get(start)! + 1);
    mapped.set(cut, next);
    previous = next;
  }
  return mapped;
}

/** Subtitles keep their look in a frame of another size. */
function resizeSubtitles(p: Project, settings: ProjectSettings): Project {
  const { settings: old, subtitles } = p;
  if (!subtitles || (settings.width === old.width && settings.height === old.height)) return p;
  return { ...p, subtitles: { ...subtitles, style: resizeSubtitleStyle(subtitles.style, old, settings) } };
}

export const setSettings: Ops['setSettings'] = (before, patch) => {
  const settings = mergeSettings(before.settings, patch);
  if (settings === before.settings) return before;
  const p = resizeSubtitles(before, settings);
  const { fps: old } = p.settings;
  const ratio = (settings.fps.num * old.den) / (settings.fps.den * old.num);
  if (settings.fps === old || ratio === 1) return { ...p, settings };

  const cuts = mapCuts(p, ratio);
  const rescaledClips = mapClips(p, (clip) => {
    const start = cuts.get(clip.start)!;
    const next = mapAnimated(clip, (a) => retimeKeyframes(a, (frame) => frame * ratio));
    return fitExtras({
      ...next,
      start,
      duration: cuts.get(clipEnd(clip))! - start,
      fadeIn: clip.fadeIn * ratio,
      fadeOut: clip.fadeOut * ratio,
      transitionIn: clip.transitionIn && { ...clip.transitionIn, duration: clip.transitionIn.duration * ratio },
    });
  });
  const { subtitles } = p;
  const rescaled = subtitles
    ? { ...rescaledClips, subtitles: { ...subtitles, items: rescaleSubtitles(subtitles.items, ratio) } } : rescaledClips;
  if (isTooLong(rescaled)) return before;
  const markers = p.markers.map((m) => ({ ...m, frame: markerFrame(m.frame * ratio) }));
  return { ...rescaled, settings, markers };
};

export const rename: Ops['rename'] = (p, name) => (name === p.name ? p : { ...p, name });

export const addAssets: Ops['addAssets'] = (p, assets) => {
  const fresh = assets.filter((a) => p.assets[a.id] !== a);
  if (fresh.length === 0) return p;
  return { ...p, assets: { ...p.assets, ...Object.fromEntries(fresh.map((a) => [a.id, a])) } };
};

/** Does nothing when a clip on a locked track needs the asset. */
export const removeAsset: Ops['removeAsset'] = (p, assetId) => {
  if (!Object.hasOwn(p.assets, assetId)) return p;
  const users = locateClips(p, (c) => c.kind === 'media' && c.assetId === assetId);
  if (users.some((u) => u.track.locked)) return p;
  const { [assetId]: _, ...assets } = p.assets;
  return { ...finish(p, removeClips(p, new Set(users.map((u) => u.clip.id)))), assets };
};

/** Where tracks of a kind may be in the list, for a new track or for one that is moved. */
function trackRegion(p: Project, kind: TrackKind): { first: number; count: number } {
  return { first: kind === 'video' ? 0 : countTracks(p, 'video'), count: countTracks(p, kind) };
}

/** `index` is the place in `project.tracks`, kept within the tracks of that kind; by default the outermost. */
export const addTrack: Ops['addTrack'] = (p, kind, index) => {
  const { first, count } = trackRegion(p, kind);
  const at = clamp(whole(index ?? NaN, kind === 'video' ? first : first + count), first, first + count);
  const letter = kind === 'video' ? 'V' : 'A';
  const names = new Set(p.tracks.map((t) => t.name));
  let number = 1;
  while (names.has(`${letter}${number}`)) number++;
  return { ...p, tracks: p.tracks.toSpliced(at, 0, createTrack(kind, `${letter}${number}`)) };
};

export const removeTrack: Ops['removeTrack'] = (p, trackId) => {
  const track = p.tracks.find((t) => t.id === trackId);
  if (!track || track.locked) return p;
  return finish(p, { ...p, tracks: p.tracks.filter((t) => t !== track) });
};

export const updateTrack: Ops['updateTrack'] = (p, trackId, patch) => {
  const index = p.tracks.findIndex((t) => t.id === trackId);
  const old = p.tracks[index];
  if (!old) return p;
  const volume = patch.volume !== undefined && Number.isFinite(patch.volume) ? Math.max(0, patch.volume) : old.volume;
  const next: Track = { ...old, ...patch, volume, id: old.id, kind: old.kind, clips: old.clips };
  const same = (Object.keys(next) as (keyof Track)[]).every((key) => next[key] === old[key]);
  return same ? p : finish(p, { ...p, tracks: p.tracks.with(index, next) });
};

/** `toIndex` is the track's final place in `project.tracks`, kept within its kind. */
export const moveTrack: Ops['moveTrack'] = (p, trackId, toIndex) => {
  const from = p.tracks.findIndex((t) => t.id === trackId);
  const track = p.tracks[from];
  if (!track) return p;
  const { first, count } = trackRegion(p, track.kind);
  const to = clamp(whole(toIndex, from), first, first + count - 1);
  return to === from ? p : { ...p, tracks: p.tracks.toSpliced(from, 1).toSpliced(to, 0, track) };
};

const markerFrame = (frame: number, fallback = 0): number => clamp(whole(frame, fallback), 0, MAX_FRAME);

const byFrame = (a: Marker, b: Marker): number => a.frame - b.frame;

/** A second marker on the same frame is not made; a name given for it goes to the one that is there. */
export const addMarker: Ops['addMarker'] = (p, frame, name) => {
  const at = markerFrame(frame);
  const existing = p.markers.find((m) => m.frame === at);
  if (existing) return name === undefined ? p : updateMarker(p, existing.id, { name });
  const marker = { id: newId(), frame: at, name: name ?? `Marker ${p.markers.length + 1}`, color: DEFAULT_MARKER_COLOR };
  return { ...p, markers: [...p.markers, marker].sort(byFrame) };
};

export const removeMarker: Ops['removeMarker'] = (p, id) =>
  (p.markers.some((m) => m.id === id) ? { ...p, markers: p.markers.filter((m) => m.id !== id) } : p);

export const updateMarker: Ops['updateMarker'] = (p, id, patch) => {
  const index = p.markers.findIndex((m) => m.id === id);
  const old = p.markers[index];
  if (!old) return p;
  const next: Marker = { ...old, ...patch, id: old.id, frame: markerFrame(patch.frame ?? NaN, old.frame) };
  if (next.frame === old.frame && next.name === old.name && next.color === old.color) return p;
  return { ...p, markers: p.markers.with(index, next).sort(byFrame) };
};
