import type { Id, Project } from './types';

/** Frames worth snapping to, sorted and unique: 0, clip edges, markers and the playhead. */
export function snapPoints(
  project: Project, options: { excludeClipIds?: Iterable<Id>; playhead?: number } = {},
): number[] {
  const excluded = new Set(options.excludeClipIds);
  const points = new Set<number>([0]);
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (excluded.has(clip.id)) continue;
      points.add(clip.start);
      points.add(clip.start + clip.duration);
    }
  }
  for (const marker of project.markers) points.add(marker.frame);
  if (options.playhead !== undefined) points.add(options.playhead);
  return [...points].sort((a, b) => a - b);
}

/** Adjusts `delta` so that the edge nearest to a snap point lands on it, if one is within `threshold` frames. */
export function snapDelta(
  { points, edges, delta, threshold }: { points: readonly number[]; edges: readonly number[]; delta: number; threshold: number },
): { delta: number; snappedTo: number | null } {
  let correction = 0;
  let snappedTo: number | null = null;
  for (const edge of edges) {
    const target = edge + delta;
    let low = 0;
    let high = points.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (points[middle]! < target) low = middle + 1;
      else high = middle;
    }
    for (const point of [points[low - 1], points[low]]) {
      if (point === undefined) continue;
      const distance = Math.abs(point - target);
      if (distance <= threshold && (snappedTo === null || distance < Math.abs(correction))) {
        correction = point - target;
        snappedTo = point;
      }
    }
  }
  return { delta: delta + correction, snappedTo };
}
