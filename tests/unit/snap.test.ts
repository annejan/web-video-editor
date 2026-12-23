import { describe, expect, it } from 'vitest';
import { ops } from '../../src/core/ops';
import { snapDelta, snapPoints } from '../../src/core/snap';
import { clipAt, newProject, put } from './helpers';

describe('snapping', () => {
  it('collects edges, markers and the playhead', () => {
    let p = put(newProject(), 'silent', 'V1', 100, 50);
    p = ops.addMarker(put(p, 'silent', 'V2', 150, 25), 70);
    expect(snapPoints(p)).toEqual([0, 70, 100, 150, 175]);
    expect(snapPoints(p, { excludeClipIds: [clipAt(p, 'V1').id], playhead: 33 })).toEqual([0, 33, 70, 150, 175]);
  });

  it('snaps the nearest edge', () => {
    const points = [0, 100, 200];
    expect(snapDelta({ points, edges: [10, 60], delta: 37, threshold: 5 })).toEqual({ delta: 40, snappedTo: 100 });
    expect(snapDelta({ points, edges: [10, 62], delta: 88, threshold: 5 })).toEqual({ delta: 90, snappedTo: 100 });
    expect(snapDelta({ points, edges: [10, 60], delta: 20, threshold: 5 })).toEqual({ delta: 20, snappedTo: null });
    expect(snapDelta({ points, edges: [250], delta: -50, threshold: 0 })).toEqual({ delta: -50, snappedTo: 200 });
    expect(snapDelta({ points: [], edges: [1], delta: 3, threshold: 9 })).toEqual({ delta: 3, snappedTo: null });
  });
});
