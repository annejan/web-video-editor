import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { store } from '../../core/store';
import type { Id } from '../../core/types';
import { findClip } from '../components/clips';
import type { PlacedClip } from '../components/clips';
import { fadeGesture, moveGesture, slipGesture, spacerGesture, transitionGesture, trimGesture } from './clip-gestures';
import { openMenu } from './ContextMenu';
import { clipAtPixel } from './lane-geometry';
import { layoutTracks, trackHeights, trackIndexAt } from './layout';
import { live, setLive } from './live';
import { clipMenu, gapMenu, openInClipMonitor } from './menus';
import { isDragging } from './pointer';
import { razorAt, razorFrame } from './razor';
import { scrubTo } from './Ruler';
import { bandGesture, pressClip, select, withLinks } from './selection';
import { view } from './view';

/** What the user does in the track area, by tool and by what is under the pointer. */

function clipOfElement(target: EventTarget): PlacedClip | null {
  const id = target instanceof Element ? target.closest<HTMLElement>('[data-clip-id]')?.dataset['clipId'] : undefined;
  return id ? findClip(store.getState().project, id) ?? null : null;
}

/** The narrowest clips have no element; those are found by their position in the lane. */
function clipUnder({ target, clientX }: { target: EventTarget; clientX: number }): PlacedClip | null {
  const placed = clipOfElement(target);
  if (placed || !(target instanceof Element)) return placed;
  const trackId = target.closest<HTMLElement>('.tl-lane')?.dataset['trackId'];
  const track = store.getState().project.tracks.find((t) => t.id === trackId);
  const clip = track && clipAtPixel(track.clips, view.pixelAt(clientX), view.zoom);
  return clip ? { clip, track } : null;
}

function trackUnder(clientY: number) {
  const { tracks } = store.getState().project;
  const index = trackIndexAt(layoutTracks(tracks, trackHeights.get()), view.yAt(clientY));
  return index === null ? null : tracks[index]!;
}

const partUnder = (target: EventTarget): string | undefined =>
  (target instanceof Element ? target.closest<HTMLElement>('[data-part]')?.dataset['part'] : undefined);

export function onLanePointerDown(e: PointerEvent): void {
  if (e.button !== 0 || isDragging()) return;
  // Takes the focus out of a field elsewhere, so that its value is accepted and the keys work here.
  view.body?.focus({ preventScroll: true });
  const { tool } = store.getState();
  const placed = clipUnder(e);
  const ev = e.nativeEvent;
  store.set({ activeMonitor: 'project' });

  if (tool === 'razor') {
    const clip = e.shiftKey ? null : placed?.clip ?? null;
    if (e.shiftKey || (placed && !placed.track.locked)) razorAt(razorFrame(e.clientX, clip), clip);
    return;
  }
  if (tool === 'spacer') {
    spacerGesture(ev, trackUnder(e.clientY)?.id ?? null);
    return;
  }
  if (!placed) {
    const frame = view.frameAt(e.clientX);
    bandGesture(ev, () => {
      if (!e.shiftKey && !e.ctrlKey && !e.metaKey) select([]);
      scrubTo(frame);
    });
    return;
  }
  const id = placed.clip.id;
  if (placed.track.locked) {
    bandGesture(ev, pressClip(id, e));
    return;
  }
  if (tool === 'slip') {
    slipGesture(ev, placed, pressClip(id, e));
    return;
  }
  switch (partUnder(e.target)) {
    case 'trim-start': keepSelected(id); return trimGesture(ev, placed, 'start');
    case 'trim-end': keepSelected(id); return trimGesture(ev, placed, 'end');
    case 'fade-in': keepSelected(id); return fadeGesture(ev, placed, 'in');
    case 'fade-out': keepSelected(id); return fadeGesture(ev, placed, 'out');
    case 'transition': keepSelected(id); return transitionGesture(ev, placed);
    default: {
      const onClick = pressClip(id, e);
      const { selection } = store.getState();
      moveGesture(ev, placed, selection.includes(id) ? selection : [id], onClick);
    }
  }
}

/** Dragging a handle of a clip outside the selection selects that clip. */
function keepSelected(id: Id): void {
  const { project, selection } = store.getState();
  if (!selection.includes(id)) select(withLinks(project, [id]));
}

/** Shows where the razor would cut. */
export function onLanePointerMove(e: PointerEvent): void {
  if (store.getState().tool !== 'razor' || isDragging()) return;
  const placed = clipUnder(e);
  const possible = e.shiftKey || (placed !== null && !placed.track.locked);
  if (!possible) {
    hideRazor();
    return;
  }
  const frame = razorFrame(e.clientX, e.shiftKey ? null : placed!.clip);
  const trackId = e.shiftKey ? null : placed!.track.id;
  const now = live.get().razor;
  if (now?.frame !== frame || now.trackId !== trackId) setLive({ razor: { frame, trackId } });
}

export function hideRazor(): void {
  if (live.get().razor) setLive({ razor: null });
}

export function onLaneDoubleClick(e: MouseEvent): void {
  const placed = store.getState().tool === 'select' ? clipUnder(e) : null;
  if (placed) openInClipMonitor(placed.clip);
}

export function onLaneContextMenu(e: MouseEvent): void {
  e.preventDefault();
  if (isDragging()) return;
  const placed = clipUnder(e);
  const box = (e.target as Element).getBoundingClientRect();
  // The menu key gives the element's corner or nothing as position.
  const x = e.clientX || Math.max(box.left + 8, view.lanes?.getBoundingClientRect().left ?? 0);
  const y = e.clientY || box.top + 8;
  const frame = Math.max(0, Math.round(view.frameAt(x)));
  if (placed) {
    const { project, selection } = store.getState();
    if (!selection.includes(placed.clip.id)) select(withLinks(project, [placed.clip.id]));
    openMenu(x, y, clipMenu(placed.clip, placed.track, frame));
  } else {
    openMenu(x, y, gapMenu(trackUnder(y), frame));
  }
}

/**
 * Keys for a clip that was reached with Tab. A mouse click focuses the timeline and not the clip, so the arrow
 * keys keep moving the playhead for people who work with the mouse.
 */
export function onLaneKeyDown(e: KeyboardEvent, setFocus: (id: Id) => void): void {
  const placed = clipOfElement(e.target);
  if (!placed || e.altKey) return;
  const { clip, track } = placed;
  if (e.key === 'Enter') {
    pressClip(clip.id, e)();
  } else {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return;
    const next = neighbour(placed, e.key, track.clips.indexOf(clip));
    if (next === undefined) return;
    if (next) setFocus(next);
  }
  e.preventDefault();
  e.stopPropagation();
}

/** Undefined for keys that do nothing here, null at the end of the row. */
function neighbour({ clip, track }: PlacedClip, key: string, at: number): Id | null | undefined {
  if (key === 'ArrowLeft') return track.clips[at - 1]?.id ?? null;
  if (key === 'ArrowRight') return track.clips[at + 1]?.id ?? null;
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return undefined;
  const { tracks } = store.getState().project;
  const step = key === 'ArrowUp' ? -1 : 1;
  const middle = clip.start + clip.duration / 2;
  for (let i = tracks.findIndex((t) => t.id === track.id) + step; tracks[i]; i += step) {
    const { clips } = tracks[i]!;
    if (clips.length === 0) continue;
    const distance = (c: typeof clip) => Math.abs(c.start + c.duration / 2 - middle);
    return clips.reduce((best, c) => (distance(c) < distance(best) ? c : best)).id;
  }
  return null;
}
