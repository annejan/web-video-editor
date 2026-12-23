import { store } from '../../core/store';
import type { Project } from '../../core/types';
import { edgeScroller } from './edge-scroll';
import { clearLive, live } from './live';
import { view } from './view';

const THRESHOLD = 4;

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
  /** Called on every movement past the threshold, also when the timeline moves under a pointer at rest, and when a modifier key changes. */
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

  let shown = { frame: NaN, y: NaN, zoom: NaN };
  const speedX = edgeScroller(startX);
  const speedY = edgeScroller(startY);

  const point = (): DragPoint => {
    const frame = view.frameAt(last.clientX);
    return { ...last, frame, delta: Math.round(frame - startFrame), y: view.yAt(last.clientY) };
  };

  const update = () => {
    const p = point();
    shown = { frame: p.frame, y: p.y, zoom: view.zoom };
    handlers.move(p);
  };

  /** Scrolling and zooming, by the wheel or at an edge, bring another place under the pointer. */
  const follow = () => {
    const { frame, y } = point();
    if (frame !== shown.frame || y !== shown.y || view.zoom !== shown.zoom) update();
  };

  const start = () => {
    started = true;
    try {
      holder?.setPointerCapture(pointerId);
    } catch {
      // The pointer was already released.
    }
    raf = requestAnimationFrame(everyPicture);
  };

  const everyPicture = () => {
    raf = requestAnimationFrame(everyPicture);
    if (handlers.autoScroll) scrollAtEdges();
    follow();
  };

  const scrollAtEdges = () => {
    const rect = view.lanes?.getBoundingClientRect();
    const frame = view.body?.getBoundingClientRect();
    if (!rect || !frame) return;
    if (handlers.autoScroll !== 'y') {
      const speed = speedX(last.clientX, rect.left, rect.left + view.width);
      if (speed) view.scrollBy(speed);
    }
    if (handlers.autoScroll !== 'x' && view.body) {
      const speed = speedY(last.clientY, frame.top, frame.bottom);
      if (speed) view.body.scrollTop += speed;
    }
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
    update();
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
    if (started) update();
  };

  const finish = (released: boolean) => {
    // What is committed is what lies under the pointer now.
    if (released && started) follow();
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
    update();
  }
}

/** Makes the project of a preview the real one, as one undo step. */
export function commit(label: string, start: Project, next: Project): void {
  if (next !== start) store.edit(label, (p) => (p === start ? next : p));
}
