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

interface SnapOptions {
  /** Default true. */
  withPlayhead?: boolean;
  /** Leaves out the frames for which it says no. */
  useful?: (frame: number) => boolean;
}

/** Snapping for one gesture: the points are gathered once, from the project as it was at the start. */
export function createSnapper(
  project: Project, excludeClipIds: Id[], { withPlayhead = true, useful }: SnapOptions = {},
): (edges: number[], delta: number) => Snapped {
  const { playhead } = store.getState();
  const all = snapPoints(project, { excludeClipIds, ...(withPlayhead ? { playhead } : {}) });
  const points = useful ? all.filter(useful) : all;
  return (edges, delta) => {
    if (!store.getState().snapping) return { delta, snappedTo: null };
    return snapDelta({ points, edges, delta, threshold: SNAP_PIXELS / view.zoom });
  };
}

/** Time code with a sign, for the length of a change. */
export function signedTimecode(frames: number, fps: Rational): string {
  return `${frames < 0 ? '−' : '+'}${formatTimecode(Math.abs(frames), fps)}`;
}
