import { ops } from '../../core/ops';
import { store } from '../../core/store';
import type { Clip, Id, Project } from '../../core/types';
import { withPartners } from '../components/clips';
import { firstAfter } from './lane-geometry';
import { createSnapper } from './snapping';
import { view } from './view';

/** Cuts the clip under the pointer with its partners, or all tracks with Shift. */
export function razorAt(frame: number, clip: Clip | null): void {
  if (clip) store.edit('Split clip', (p) => ops.splitAt(p, { frame, ids: [clip.id] }));
  else store.edit('Split all tracks', (p) => ops.splitAt(p, { frame }));
}

const crosses = (clip: Clip | undefined, frame: number): boolean =>
  clip !== undefined && clip.start < frame && frame < clip.start + clip.duration;

/** Whether a cut at a frame divides anything: the clip or a partner of it, or with null a clip on any unlocked track. */
function dividesAt(project: Project, clip: Clip | null): (frame: number) => boolean {
  if (!clip) {
    const tracks = project.tracks.filter((t) => !t.locked);
    return (frame) => tracks.some(({ clips }) => crosses(clips[firstAfter(clips, frame)], frame));
  }
  const group = withPartners(project, [clip.id]).filter((m) => !m.track.locked);
  return (frame) => group.some((m) => crosses(m.clip, frame));
}

let snapper: { project: Project; playhead: number; clipId: Id | null; snap: ReturnType<typeof createSnapper> } | null = null;

/**
 * Where the razor cuts for a pointer position. It snaps to the playhead, markers and edges on other tracks, but not to a
 * place where there is nothing to cut, such as the edges of the clip itself.
 */
export function razorFrame(clientX: number, clip: Clip | null): number {
  const { project, playhead } = store.getState();
  const clipId = clip?.id ?? null;
  if (snapper?.project !== project || snapper.playhead !== playhead || snapper.clipId !== clipId) {
    snapper = { project, playhead, clipId, snap: createSnapper(project, [], { useful: dividesAt(project, clip) }) };
  }
  const at = Math.max(0, Math.round(view.frameAt(clientX)));
  // On the first or last pixel of a clip the nearest frame may be its edge.
  const inside = clip ? Math.min(clip.start + clip.duration - 1, Math.max(clip.start + 1, at)) : at;
  return Math.max(0, Math.round(inside + snapper.snap([inside], 0).delta));
}
