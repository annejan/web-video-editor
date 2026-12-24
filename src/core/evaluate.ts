import { evalAnimated } from './animated';
import type { Scene, SceneLayer, SceneNode } from './contracts';
import { effectDef } from './effect-defs';
import { hasPicture } from './factory';
import { clipEnd, pictureTime, sourceStep } from './ops/query';
import { SUBTITLES, subtitleAt, subtitleEnd } from './subtitles';
import type { Clip, EffectInstance, Project, Track } from './types';

export { addKeyframe, ease, evalAnimated, moveKeyframe, removeKeyframe, setAnimated } from './animated';
export { evaluateAudio } from './evaluate-audio';

/** Frames; the end of the last clip on any track. Subtitles do not make the film longer. */
export const projectDuration = (project: Project): number =>
  project.tracks.reduce((end, { clips }) => Math.max(end, clips.length ? clipEnd(clips.at(-1)!) : 0), 0);

/** Frames; where the last thing on the timeline ends, for views that have to show all of it. */
export function contentEnd(project: Project): number {
  const last = project.subtitles?.items.at(-1);
  return Math.max(projectDuration(project), last ? subtitleEnd(last) : 0);
}

/** Index of the clip at `frame`, -1 in a gap. */
function clipIndexAt(track: Track, frame: number): number {
  let low = 0;
  let high = track.clips.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (track.clips[middle]!.start <= frame) low = middle + 1;
    else high = middle;
  }
  const clip = track.clips[low - 1];
  return clip && frame < clipEnd(clip) ? low - 1 : -1;
}

/** Fades and transitions count from the middle of a frame, so a ramp is symmetric and never wastes a frame on 0 or 1. */
function fadeAt(clip: Clip, offset: number): number {
  const middle = offset + 0.5;
  const fadeIn = clip.fadeIn > 0 ? Math.min(1, middle / clip.fadeIn) : 1;
  const fadeOut = clip.fadeOut > 0 ? Math.min(1, Math.max(0, clip.duration - middle) / clip.fadeOut) : 1;
  return fadeIn * fadeOut;
}

function effectsAt({ luts }: Project, effects: readonly EffectInstance[], offset: number): SceneLayer['effects'] {
  return effects.flatMap((effect) => {
    const def = effectDef(effect.type);
    if (!effect.enabled || def?.target !== 'video') return [];
    const lut = def.lut && effect.lut !== undefined ? luts?.[effect.lut] : undefined;
    return [{
      type: effect.type,
      params: Object.fromEntries(def.params.map(({ key, default: value }) => {
        const animated = effect.params[key];
        return [key, animated ? evalAnimated(animated, offset) : value];
      })),
      colors: Object.fromEntries(def.colors.map((c) => [c.key, effect.colors[c.key] ?? c.default])),
      ...(def.curves && effect.curves && { curves: effect.curves }),
      ...(lut && { lut }),
    }];
  });
}

function contentAt(project: Project, clip: Clip, offset: number): SceneLayer['content'] | null {
  if (clip.kind === 'title') return { kind: 'title', title: clip.title };
  if (clip.kind === 'color') return { kind: 'color', color: clip.color };
  const asset = project.assets[clip.assetId];
  if (!asset || !hasPicture(asset)) return null;
  if (asset.kind === 'image') return { kind: 'media', assetId: asset.id, sourceTime: 0, still: true };
  const { fps } = project.settings;
  const sourceTime = Math.min(Math.max(0, pictureTime(clip, offset, fps)), asset.duration);
  return { kind: 'media', assetId: asset.id, sourceTime, still: false, step: sourceStep(clip, fps) };
}

/** The clip's picture; `frame` may be past its end while it makes way in a transition. */
function layerAt(project: Project, clip: Clip, frame: number): SceneLayer | null {
  const offset = frame - clip.start;
  const content = contentAt(project, clip, offset);
  if (!content) return null;
  const { x, y, scale, rotation, opacity } = clip.transform;
  return {
    clipId: clip.id,
    // The outgoing clip keeps its key during a transition, so its decoder simply runs on.
    key: clip.id,
    content,
    x: evalAnimated(x, offset),
    y: evalAnimated(y, offset),
    scale: evalAnimated(scale, offset),
    rotation: evalAnimated(rotation, offset),
    opacity: Math.min(1, Math.max(0, evalAnimated(opacity, offset))) * fadeAt(clip, offset),
    fit: clip.fit,
    blend: clip.blend,
    effects: effectsAt(project, clip.effects, offset),
  };
}

function nodeAt(project: Project, track: Track, frame: number): SceneNode | null {
  const index = clipIndexAt(track, frame);
  const clip = track.clips[index];
  const layer = clip && layerAt(project, clip, frame);
  if (!clip || !layer) return null;
  const transition = clip.transitionIn;
  const offset = frame - clip.start;
  if (!transition || offset >= transition.duration) return { kind: 'layer', layer };
  const before = track.clips[index - 1];
  return {
    kind: 'transition',
    type: transition.type,
    progress: (offset + 0.5) / transition.duration,
    from: before && clipEnd(before) === clip.start ? layerAt(project, before, frame) : null,
    to: layer,
  };
}

function subtitleNode({ subtitles }: Project, frame: number): SceneNode[] {
  const subtitle = subtitles && !subtitles.hidden ? subtitleAt(subtitles.items, frame) : null;
  if (!subtitle?.text.trim()) return [];
  const { id, text } = subtitle;
  const content = { kind: 'subtitle' as const, text, style: subtitles!.style };
  // One key for all: only one is shown at a time, so the next takes over the texture.
  const layer: SceneLayer = {
    clipId: id, key: SUBTITLES, content, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, fit: 'none', blend: 'normal', effects: [],
  };
  return [{ kind: 'layer', layer }];
}

export function evaluateScene(project: Project, frame: number): Scene {
  const { width, height, background } = project.settings;
  const nodes = project.tracks
    .filter((track) => track.kind === 'video' && !track.hidden)
    .reverse()
    .flatMap((track) => nodeAt(project, track, frame) ?? []);
  return { frame, width, height, background, nodes: [...nodes, ...subtitleNode(project, frame)] };
}
