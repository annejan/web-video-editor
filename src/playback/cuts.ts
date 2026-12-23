import type { SceneLayer, SceneNode } from '../core/contracts';
import { evaluateScene } from '../core/evaluate';
import { clipEnd, sourceStep } from '../core/ops/query';
import type { Clip, Id, Project } from '../core/types';

const cache = new WeakMap<Project, number[]>();
const runs = new WeakMap<Project, ReadonlyMap<Id, Id>>();

/** Fractions of a source frame that a clip may be off and still count as the continuation of the one before. */
const SEAM_TOLERANCE = 0.05;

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

/** Whether `clip` goes on where `before` stops, as after a split: the same decoder can simply run on. */
function continues(before: Clip | undefined, clip: Clip, project: Project): boolean {
  if (before?.kind !== 'media' || clip.kind !== 'media' || clip.transitionIn) return false;
  if (before.assetId !== clip.assetId || before.speed !== clip.speed || clipEnd(before) !== clip.start) return false;
  const step = sourceStep(clip, project.settings.fps);
  return Math.abs(before.sourceIn + before.duration * step - clip.sourceIn) < step * SEAM_TOLERANCE;
}

/** The key under which each clip's pictures are decoded: that of the first of the clips that continue each other. */
export function streamKeys(project: Project): ReadonlyMap<Id, Id> {
  const cached = runs.get(project);
  if (cached) return cached;
  const keys = new Map<Id, Id>();
  for (const track of project.tracks) {
    if (track.kind !== 'video') continue;
    track.clips.forEach((clip, i) => {
      const before = track.clips[i - 1];
      if (before && continues(before, clip, project)) keys.set(clip.id, keys.get(before.id) ?? before.id);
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
  /** Source seconds of the first picture that will be needed. */
  time: number;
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
        found.set(key, { key, assetId: content.assetId, still: content.still, time: content.sourceTime });
      }
    }
  }
  return [...found.values()];
}
