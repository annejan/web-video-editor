import type { SceneLayer, SceneNode } from '../core/contracts';
import { evaluateScene } from '../core/evaluate';
import type { Project } from '../core/types';

const cache = new WeakMap<Project, number[]>();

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

/** Media layers that appear within `distance` frames of `frame`; a negative distance looks backwards. */
export function upcomingStreams(project: Project, frame: number, distance: number): UpcomingStream[] {
  const found = new Map<string, UpcomingStream>();
  const forward = distance > 0;
  const cuts = cutFrames(project).filter((cut) =>
    forward ? cut > frame && cut <= frame + distance : cut <= frame && cut > frame + distance);
  if (!forward) cuts.reverse();
  for (const cut of cuts) {
    const at = forward ? cut : cut - 1;
    if (at < 0) continue;
    for (const { key, content } of layersOf(evaluateScene(project, at).nodes)) {
      if (content.kind === 'media' && !found.has(key)) {
        found.set(key, { key, assetId: content.assetId, still: content.still, time: content.sourceTime });
      }
    }
  }
  return [...found.values()];
}
