import { clipEnd, freezableAt, isStill, ops } from '../../core/ops';
import { store } from '../../core/store';
import type { Id, MediaClip, Project } from '../../core/types';
import { findClip, withPartners } from '../components/clips';
import { toast } from '../components/ui-state';
import { place } from './place';

/** Clips that play backwards, and freeze frames. */

const moving = (project: Project, ids: readonly Id[]): MediaClip[] =>
  withPartners(project, ids).flatMap(({ clip }) => (clip.kind === 'media' && !isStill(project, clip) ? [clip] : []));

/** Whether there is something to turn round, and whether all of it plays backwards already. */
export function directionOf(project: Project, ids: readonly Id[]): 'forwards' | 'backwards' | null {
  const clips = moving(project, ids);
  if (clips.length === 0) return null;
  return clips.every((c) => c.reversed) ? 'backwards' : 'forwards';
}

/** With their partners, as one step. Says why when some of them stay as they are. */
export function setReversed(ids: readonly Id[], reversed: boolean): void {
  store.edit(reversed ? 'Play backwards' : 'Play forwards', (p) => ids.reduce((q, id) => ops.setReversed(q, { id, reversed }), p));
  if (moving(store.getState().project, ids).every((c) => (c.reversed ?? false) === reversed)) return;
  toast('A clip could not be turned round: it or its partner is on a locked track, or would run into the next one.', 'error');
}

export function reverseSelection(): void {
  const { project, selection } = store.getState();
  const direction = directionOf(project, selection);
  if (direction) setReversed(selection, direction === 'forwards');
  else toast(selection.length ? 'Only video and sound can be reversed.' : 'Select a clip to reverse first.');
}

function freeze(label: string, id: Id, frame: number): void {
  place(label, (p) => ops.freezeFrame(p, { id, frame }));
}

export function freezeAtPlayhead(): void {
  const { project, playhead, selection } = store.getState();
  const id = freezableAt(project, playhead, selection);
  if (id) freeze('Freeze frame', id, playhead);
  else toast('There is no video under the playhead to take a picture from, or its track is locked.');
}

/**
 * Makes a freeze frame longer or shorter. Later clips follow on all tracks, as they did when it was put in; if there is
 * no room for that when it gets shorter, only those on its own track and their partners.
 */
export function resizeFreezeFrame(clip: MediaClip, delta: number): void {
  const frame = clipEnd(clip);
  const change = { id: clip.id, edge: 'end', delta } as const;
  store.edit('Change duration', (p) => {
    if (delta > 0) return ops.trimClip(ops.insertSpace(p, { frame, delta }), change);
    const shorter = ops.trimClip(p, change);
    const now = findClip(shorter, clip.id)?.clip;
    if (!now || shorter === p) return p;
    const closed = ops.insertSpace(shorter, { frame, delta: clipEnd(now) - frame });
    const isClosed = !later(p, clip, frame) || later(closed, clip, frame + delta) !== undefined;
    return isClosed ? closed : ops.trimClip(p, { ...change, ripple: true });
  });
}

/** The clip on the same track that starts at `frame`. */
const later = (project: Project, clip: MediaClip, frame: number) =>
  findClip(project, clip.id)?.track.clips.find((c) => c.start === frame);

/** Puts a still before or after the clip, so that it lasts longer than its source. */
export function holdPicture(id: Id, which: 'first' | 'last'): void {
  const clip = findClip(store.getState().project, id)?.clip;
  if (clip) freeze(`Hold the ${which} picture`, id, which === 'first' ? clip.start : clipEnd(clip));
}
