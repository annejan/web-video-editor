import type { SceneLayer, SceneNode } from '../core/contracts';
import { evaluateScene } from '../core/evaluate';
import { clipEnd, pictureTime, sourceStep } from '../core/ops/query';
import type { Clip, Id, Project } from '../core/types';

const cache = new WeakMap<Project, number[]>();
const runs = new WeakMap<Project, ReadonlyMap<Id, Id>>();

/**
 * Frames that a clip may be off in the source and still count as the continuation of the one before. A freeze frame may
 * also repeat the last picture.
 */
const SEAM_TOLERANCE = 0.05;
const FREEZE_TOLERANCE = 1.05;

/** Frames at which a clip on a visible track starts or stops, transitions included. Sorted. */
function cutFrames(project: Project): number[] {
  const cached = cache.get(project);
  if (cached) return cached;
  const frames = new Set<number>();
  for (const track of project.tracks) {
    if (track.kind !== 'video' || track.hidden) continue;
    for (const clip of track.clips) {
      frames.add(clip.start);
      frames.add(clip.start + clip.duration);
      if (clip.transitionIn) frames.add(clip.start + clip.transitionIn.duration);
    }
  }
  const sorted = [...frames].sort((a, b) => a - b);
  cache.set(project, sorted);
  return sorted;
}

/**
 * Whether `clip` goes on where `before` stops, as after a split: the same decoder can simply run on. `step` is that of
 * the last moving clip before it, if any: a decoder does not turn around at a freeze frame.
 */
function continues(before: Clip, clip: Clip, step: number, { settings: { fps } }: Project): boolean {
  if (before.kind !== 'media' || clip.kind !== 'media' || clip.transitionIn) return false;
  if (before.assetId !== clip.assetId || clipEnd(before) !== clip.start) return false;
  const own = sourceStep(clip, fps);
  if (own !== 0 && step !== 0 && own !== step) return false;
  // Backwards takes a run-up. As a stream of its own it is opened while the freeze frame before it is shown.
  if (own < 0 && step === 0) return false;
  const off = Math.abs(pictureTime(before, before.duration, fps) - pictureTime(clip, 0, fps));
  return off <= Math.abs(own || step) * (clip.frozen ? FREEZE_TOLERANCE : SEAM_TOLERANCE);
}

/** The key under which each clip's pictures are decoded: that of the first of the clips that continue each other. */
export function streamKeys(project: Project): ReadonlyMap<Id, Id> {
  const cached = runs.get(project);
  if (cached) return cached;
  const keys = new Map<Id, Id>();
  for (const track of project.tracks) {
    if (track.kind !== 'video') continue;
    let step = 0;
    track.clips.forEach((clip, i) => {
      const before = track.clips[i - 1];
      if (before && continues(before, clip, step, project)) keys.set(clip.id, keys.get(before.id) ?? before.id);
      else step = 0;
      if (clip.kind === 'media') step = sourceStep(clip, project.settings.fps) || step;
    });
  }
  runs.set(project, keys);
  return keys;
}

export function layersOf(nodes: readonly SceneNode[]): SceneLayer[] {
  return nodes.flatMap((n) => (n.kind === 'layer' ? [n.layer] : n.from ? [n.from, n.to] : [n.to]));
}

export interface UpcomingStream {
  key: string;
  assetId: string;
  /** An image: the same picture all the time. */
  still: boolean;
  /** Source seconds of the first picture that will be needed, and from there to the next one. */
  time: number;
  step: number;
}

/**
 * Media layers that appear within `distance` frames of `frame`, nearest first; a negative distance looks backwards.
 * Those further away than `near` frames are left out once there are `limit` in all.
 */
export function upcomingStreams(
  project: Project, frame: number, distance: number, near = Infinity, limit = Infinity,
): UpcomingStream[] {
  const found = new Map<string, UpcomingStream>();
  const keys = streamKeys(project);
  const forward = distance > 0;
  const cuts = cutFrames(project).filter((cut) =>
    forward ? cut > frame && cut <= frame + distance : cut <= frame && cut > frame + distance);
  if (!forward) cuts.reverse();
  for (const cut of cuts) {
    if (Math.abs(cut - frame) > near && found.size >= limit) break;
    const at = forward ? cut : cut - 1;
    if (at < 0) continue;
    for (const { key: layer, content } of layersOf(evaluateScene(project, at).nodes)) {
      const key = keys.get(layer) ?? layer;
      if (content.kind === 'media' && !found.has(key)) {
        found.set(key, { key, assetId: content.assetId, still: content.still, time: content.sourceTime, step: content.step ?? 0 });
      }
    }
  }
  return [...found.values()];
}
