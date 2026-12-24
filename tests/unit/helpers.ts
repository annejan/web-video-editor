import { expect } from 'vitest';
import { hasSound } from '../../src/core/factory';
import { ops } from '../../src/core/ops';
import { framesToSeconds } from '../../src/core/time';
import type { Asset, Clip, Id, MediaClip, Project, Track } from '../../src/core/types';

export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

const base = { size: 1000, lastModified: 1, mime: '' };
const picture = { width: 640, height: 360, fps: 25, codec: 'avc', decodable: true };
const sound = { channels: 2, sampleRate: 48000, codec: 'aac', decodable: true };

/** Ten seconds with sound, ten seconds without, sound only, a still, and one shorter than a frame. */
export const ASSETS = {
  film: { ...base, id: 'film', kind: 'video', name: 'film.mp4', duration: 10, video: picture, audio: sound },
  silent: { ...base, id: 'silent', kind: 'video', name: 'silent.mp4', duration: 10, video: picture },
  music: { ...base, id: 'music', kind: 'audio', name: 'music.mp3', duration: 60, audio: sound },
  still: { ...base, id: 'still', kind: 'image', name: 'still.png', duration: 0, video: { ...picture, fps: 0 } },
  blip: { ...base, id: 'blip', kind: 'video', name: 'blip.mp4', duration: 0.01, video: picture, audio: sound },
} satisfies Record<string, Asset>;

export const newProject = (): Project => deepFreeze(ops.addAssets(ops.createProject(), Object.values(ASSETS)));

export const track = (p: Project, name: string): Track => {
  const found = p.tracks.find((t) => t.name === name);
  if (!found) throw new Error(`No track ${name}`);
  return found;
};

/** "start-end" for every clip on a track. */
export const spans = (p: Project, name: string): string[] =>
  track(p, name).clips.map((c) => `${c.start}-${c.start + c.duration}`);

export const clipAt = (p: Project, name: string, index = 0): Clip => {
  const clip = track(p, name).clips.at(index);
  if (!clip) throw new Error(`No clip ${index} on ${name}`);
  return clip;
};
export const mediaAt = (p: Project, name: string, index = 0): MediaClip => clipAt(p, name, index) as MediaClip;

/** Places part of an asset, given in frames. */
export function put(p: Project, assetId: Id, trackName: string, start: number, length: number, from = 0): Project {
  const { fps } = p.settings;
  const result = ops.placeAsset(p, {
    assetId, trackId: track(p, trackName).id, start, mode: 'overwrite',
    sourceIn: framesToSeconds(from, fps), sourceOut: framesToSeconds(from + length, fps),
  });
  expect(result.clipIds.length).toBeGreaterThan(0);
  return deepFreeze(result.project);
}

export const lock = (p: Project, name: string, locked = true): Project =>
  deepFreeze(ops.updateTrack(p, track(p, name).id, { locked }));

/** Seconds beyond the end of the asset, or before its start, that a clip would play; negative when there is some left. */
export function overshoot(p: Project, clip: Clip): number {
  if (clip.kind !== 'media') return -Infinity;
  const asset = p.assets[clip.assetId]!;
  if (asset.kind === 'image' || clip.frozen) return -Infinity;
  if (clip.reversed) return Math.max(framesToSeconds(clip.duration, p.settings.fps) * clip.speed - clip.sourceIn, clip.sourceIn - asset.duration);
  return clip.sourceIn + framesToSeconds(clip.duration, p.settings.fps) * clip.speed - asset.duration;
}

export function checkInvariants(p: Project, slack = 0): void {
  const ids = new Set<Id>();
  const links = new Map<Id, { count: number; locked: boolean }>();
  let audioSeen = false;
  for (const t of p.tracks) {
    if (t.kind === 'audio') audioSeen = true;
    else if (audioSeen) throw new Error('video track below an audio track');
    let end = 0;
    for (const c of t.clips) {
      const problem = (text: string) => new Error(`${t.name}, clip ${c.start}+${c.duration}: ${text}`);
      if (ids.has(c.id)) throw problem('duplicate id');
      ids.add(c.id);
      if (![c.start, c.duration, c.fadeIn, c.fadeOut].every(Number.isSafeInteger)) throw problem('not whole numbers');
      if (c.start < end) throw problem(`overlaps the clip before it, which ends at ${end}`);
      if (c.duration < 1) throw problem('shorter than a frame');
      if (c.fadeIn < 0 || c.fadeOut < 0 || c.fadeIn + c.fadeOut > c.duration) throw problem('fades do not fit');
      const transition = c.transitionIn;
      if (transition && !(Number.isSafeInteger(transition.duration) && transition.duration >= 1 && transition.duration <= c.duration)) {
        throw problem('transition does not fit');
      }
      if (t.kind === 'audio' && (c.kind !== 'media' || !hasSound(p.assets[c.assetId]!))) throw problem('silent clip on an audio track');
      if (c.kind === 'media') {
        if (!p.assets[c.assetId]) throw problem('unknown asset');
        if (!(c.sourceIn >= 0) || !(c.speed > 0)) throw problem('impossible source range');
        const step = framesToSeconds(1, p.settings.fps) * c.speed;
        if (c.duration > 1 && overshoot(p, c) > 0.102 * step + slack + 1e-9) throw problem(`passes its source by ${overshoot(p, c)} s`);
      }
      if (c.linkId !== null) {
        const link = links.get(c.linkId) ?? { count: 0, locked: false };
        links.set(c.linkId, { count: link.count + 1, locked: link.locked || t.locked });
      }
      end = c.start + c.duration;
    }
  }
  let end = 0;
  for (const s of p.subtitles?.items ?? []) {
    const problem = (text: string) => new Error(`subtitle ${s.start}+${s.duration}: ${text}`);
    if (ids.has(s.id)) throw problem('duplicate id');
    ids.add(s.id);
    if (![s.start, s.duration].every(Number.isSafeInteger) || s.duration < 1) throw problem('not whole frames');
    if (s.start < end) throw problem(`overlaps the one before it, which ends at ${end}`);
    end = s.start + s.duration;
  }
  const wanted = new Set(p.tracks.flatMap((t) => t.clips).flatMap((c) => c.effects.flatMap((e) => e.lut ?? [])));
  const stored = Object.keys(p.luts ?? {});
  if (p.luts && stored.length === 0) throw new Error('an empty list of look-up tables');
  if (stored.length !== wanted.size || stored.some((id) => !wanted.has(id))) throw new Error(`look-up tables ${stored} for effects with ${[...wanted]}`);
  for (const [id, link] of links) if (link.count < 2 && !link.locked) throw new Error(`link ${id} has one clip`);
}
