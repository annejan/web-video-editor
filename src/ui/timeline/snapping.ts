import { snapDelta, snapPoints } from '../../core/snap';
import { store } from '../../core/store';
import { formatTimecode } from '../../core/time';
import type { Id, Project, Rational } from '../../core/types';
import { view } from './view';

const SNAP_PIXELS = 9;

export interface Snapped {
  delta: number;
  snappedTo: number | null;
}

/** Snapping for one gesture: the points are gathered once, from the project as it was at the start. */
export function createSnapper(project: Project, excludeClipIds: Id[], withPlayhead = true): (edges: number[], delta: number) => Snapped {
  const { playhead } = store.getState();
  const points = snapPoints(project, { excludeClipIds, ...(withPlayhead ? { playhead } : {}) });
  return (edges, delta) => {
    if (!store.getState().snapping) return { delta, snappedTo: null };
    return snapDelta({ points, edges, delta, threshold: SNAP_PIXELS / view.zoom });
  };
}

/** Time code with a sign, for the length of a change. */
export function signedTimecode(frames: number, fps: Rational): string {
  return `${frames < 0 ? '−' : '+'}${formatTimecode(Math.abs(frames), fps)}`;
}
