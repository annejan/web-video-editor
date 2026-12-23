import { store } from '../../core/store';
import type { Project } from '../../core/types';
import { clearLive, live } from './live';
import { view } from './view';

const THRESHOLD = 4;
const EDGE = 36;
const MAX_SPEED = 28;

export interface DragPoint {
  clientX: number;
  clientY: number;
  /** Timeline position, not rounded. */
  frame: number;
  /** Frames from where the drag began, rounded. Scrolling counts. */
  delta: number;
  /** Pixels down the track area. */
  y: number;
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
}

export interface DragHandlers {
  /** Called on every movement past the threshold, and when a modifier key changes. */
  move(p: DragPoint): void;
  /** Released after a movement. The place to commit. */
  end(p: DragPoint): void;
  /** Released without a movement. */
  click?(p: DragPoint): void;
  /** Escape, or the project changed underneath. */
  cancel?(): void;
  autoScroll?: 'x' | 'y' | 'both';
  /** Pixels before it counts as a drag; default 4. */
  threshold?: number;
}

let cancelCurrent: (() => void) | null = null;

export const isDragging = (): boolean => cancelCurrent !== null;

/** Runs one pointer gesture from press to release. */
export function beginDrag(ev: PointerEvent, handlers: DragHandlers): void {
  cancelCurrent?.();
  // The clip under the pointer may be drawn on another track halfway, so the capture is on something that stays.
  const holder = view.body;
  const { pointerId } = ev;
  const startFrame = view.frameAt(ev.clientX);
  const startX = ev.clientX;
  const startY = ev.clientY;
  const startProject = store.getState().project;
  const threshold = handlers.threshold ?? THRESHOLD;
  let last = { clientX: ev.clientX, clientY: ev.clientY, shift: ev.shiftKey, ctrl: ev.ctrlKey || ev.metaKey, alt: ev.altKey };
  let started = false;
  let raf = 0;

  const point = (): DragPoint => {
    const frame = view.frameAt(last.clientX);
    return { ...last, frame, delta: Math.round(frame - startFrame), y: view.yAt(last.clientY) };
  };

  const start = () => {
    started = true;
    try {
      holder?.setPointerCapture(pointerId);
    } catch {
      // The pointer was already released.
    }
    if (handlers.autoScroll) raf = requestAnimationFrame(scrollAtEdges);
  };

  const scrollAtEdges = () => {
    raf = requestAnimationFrame(scrollAtEdges);
    const rect = view.lanes?.getBoundingClientRect();
    const frame = view.body?.getBoundingClientRect();
    if (!rect || !frame) return;
    let moved = false;
    if (handlers.autoScroll !== 'y') {
      const speed = edgeSpeed(last.clientX, rect.left, rect.left + view.width);
      const before = view.scroll;
      if (speed) view.scrollBy(speed);
      moved = view.scroll !== before;
    }
    if (handlers.autoScroll !== 'x' && view.body) {
      const speed = edgeSpeed(last.clientY, frame.top, frame.bottom);
      const before = view.body.scrollTop;
      if (speed) view.body.scrollTop += speed;
      moved ||= view.body.scrollTop !== before;
    }
    if (moved) handlers.move(point());
  };

  const onMove = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    last = { clientX: e.clientX, clientY: e.clientY, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey };
    if (e.buttons === 0) {
      finish(false);
      return;
    }
    if (!started) {
      if (Math.hypot(e.clientX - startX, e.clientY - startY) < threshold) return;
      start();
    }
    handlers.move(point());
  };

  const onUp = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    last = { ...last, clientX: e.clientX, clientY: e.clientY };
    finish(true);
  };

  const onLost = (e: PointerEvent) => {
    if (e.pointerId === pointerId) finish(false);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && e.type === 'keydown') {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
      return;
    }
    const mods = { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey };
    if (mods.shift === last.shift && mods.ctrl === last.ctrl && mods.alt === last.alt) return;
    last = { ...last, ...mods };
    if (started) handlers.move(point());
  };

  const finish = (released: boolean) => {
    cancelAnimationFrame(raf);
    removeEventListener('pointermove', onMove);
    removeEventListener('pointerup', onUp);
    removeEventListener('pointercancel', onLost);
    removeEventListener('blur', cancel);
    removeEventListener('keydown', onKey, true);
    removeEventListener('keyup', onKey, true);
    unsubscribe();
    if (holder?.hasPointerCapture(pointerId)) holder.releasePointerCapture(pointerId);
    cancelCurrent = null;
    try {
      if (!released) handlers.cancel?.();
      else if (started) handlers.end(point());
      else handlers.click?.(point());
    } finally {
      if (live.get().gesture !== null) clearLive();
    }
  };

  const cancel = () => finish(false);
  cancelCurrent = cancel;
  addEventListener('pointermove', onMove);
  addEventListener('pointerup', onUp);
  addEventListener('pointercancel', onLost);
  addEventListener('blur', cancel);
  addEventListener('keydown', onKey, true);
  addEventListener('keyup', onKey, true);
  // An undo or a finished import during the drag makes the preview out of date.
  const unsubscribe = store.subscribe(() => {
    if (store.getState().project !== startProject) cancel();
  });
  if (threshold === 0) {
    start();
    handlers.move(point());
  }
}

function edgeSpeed(at: number, lo: number, hi: number): number {
  const over = at < lo + EDGE ? at - (lo + EDGE) : at > hi - EDGE ? at - (hi - EDGE) : 0;
  return Math.sign(over) * Math.min(MAX_SPEED, Math.ceil((Math.abs(over) / EDGE) * 12));
}

/** Makes the project of a preview the real one, as one undo step. */
export function commit(label: string, start: Project, next: Project): void {
  if (next !== start) store.edit(label, (p) => (p === start ? next : p));
}
