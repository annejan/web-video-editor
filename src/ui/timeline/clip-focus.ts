import { useCallback, useEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import { store } from '../../core/store';
import type { Id, Project, Track } from '../../core/types';
import { findClip } from '../components/clips';
import { firstAfter } from './lane-geometry';
import { view } from './view';

/** Scrolling is done when nothing has moved for this long. */
const SETTLE_MS = 150;

interface Frames {
  from: number;
  to: number;
}

const inView = (): Frames => ({ from: view.scroll / view.zoom, to: (view.scroll + view.width) / view.zoom });

/** For every track the clip that Tab reaches. */
export function tabStops(tracks: readonly Track[], seen: Frames, focused: Id | null): (Id | null)[] {
  const stops = tracks.map(({ clips }) => {
    if (focused !== null && clips.some((c) => c.id === focused)) return focused;
    const clip = clips[firstAfter(clips, seen.from)];
    return clip && clip.start < seen.to ? clip.id : null;
  });
  if (stops.some((id) => id !== null)) return stops;
  // Nothing in view: the clips can still be reached, and the view then goes to them.
  const track = tracks.findIndex((t) => t.clips.length > 0);
  return tracks.map(({ clips }, i) => (i === track ? (clips[firstAfter(clips, seen.from)] ?? clips.at(-1)!).id : null));
}

const elementOf = (id: Id): HTMLElement | null => view.lanes?.querySelector(`[data-clip-id="${CSS.escape(id)}"]`) ?? null;

/** The keyboard focus among the clips: one clip per track can be reached with Tab, the arrow keys go to the others. */
export function useClipFocus(project: Project) {
  const [focusId, setFocusId] = useState<Id | null>(null);
  const [seen, setSeen] = useState<Frames>({ from: 0, to: 0 });
  const focused = focusId !== null && findClip(project, focusId) ? focusId : null;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      const now = inView();
      setSeen((old) => (old.from === now.from && old.to === now.to ? old : now));
      // Someone who has left a clip and scrolled away starts again from what is on the screen.
      setFocusId((id) => (id !== null && document.activeElement !== elementOf(id) && !isInView(id) ? null : id));
    };
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(settle, SETTLE_MS);
    };
    later();
    const stop = view.subscribe(later);
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, []);

  const stops = useMemo(() => tabStops(project.tracks, seen, focused), [project.tracks, seen, focused]);

  const onFocus = useCallback((id: Id) => {
    setFocusId(id);
    const placed = isInView(id) ? undefined : findClip(store.getState().project, id);
    if (placed) view.reveal(placed.clip.start);
  }, []);

  const moveFocus = useCallback((id: Id) => {
    const placed = findClip(store.getState().project, id);
    if (!placed) return;
    flushSync(() => {
      view.reveal(placed.clip.start);
      setFocusId(id);
    });
    elementOf(id)?.focus({ preventScroll: true });
    view.lanes?.querySelector(`[data-track-id="${CSS.escape(placed.track.id)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, []);

  return { stops, onFocus, moveFocus };
}

function isInView(id: Id): boolean {
  const clip = findClip(store.getState().project, id)?.clip;
  const { from, to } = inView();
  return clip !== undefined && clip.start < to && clip.start + clip.duration > from;
}
