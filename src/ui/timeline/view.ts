import { contentEnd } from '../../core/evaluate';
import { store } from '../../core/store';
import { Value } from './value';

export const MIN_ZOOM = 0.0005;
export const MAX_ZOOM = 80;

/** Clips are laid out relative to an origin that rarely moves, so that scrolling is only a transform. */
const BLOCK = 2 ** 18;
/** While scrolling, the range that is drawn moves on in steps of this many pixels. */
const STEP = 512;
const OVERSCAN = 512;
const ROOM_STEP = 256;

export interface ViewWindow {
  /** CSS pixels per frame. */
  zoom: number;
  /** Timeline pixel at which the scrolled strips have their left edge. */
  origin: number;
  /** Range of timeline pixels to draw. */
  from: number;
  to: number;
  /** Upper limit of `to - from`. It does not depend on scroll or zoom, so that a canvas of this width can stay. */
  room: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const clampZoom = (zoom: number) => clamp(Number.isFinite(zoom) && zoom > 0 ? zoom : 1, MIN_ZOOM, MAX_ZOOM);

/**
 * Horizontal scroll position and zoom. Browsers limit the width of an element to some 33 million pixels, less
 * than a long project zoomed in, so the timeline scrolls by itself and only positions things near the viewport.
 */
class TimelineView {
  /** Timeline pixel at the left edge; whole pixels when applied. */
  private position = 0;
  private listeners = new Set<() => void>();
  private pendingZoom: { zoom: number; anchor: number } | null = null;
  width = 0;
  zoom = clampZoom(store.getState().zoom);
  /** Length of what is shown, including a drag preview. */
  contentFrames = 1;
  readonly window = new Value<ViewWindow>({ zoom: this.zoom, origin: 0, from: 0, to: 0, room: 0 });
  /** The element whose left edge is timeline pixel `scroll`; set by the Timeline component. */
  lanes: HTMLElement | null = null;
  body: HTMLElement | null = null;
  /** The lane of the subtitles, which is above the area that scrolls down. */
  row: HTMLElement | null = null;

  get scroll(): number {
    return Math.round(this.position);
  }

  get maxScroll(): number {
    return Math.max(0, this.contentFrames * this.zoom - this.width * 0.6);
  }

  /** Called on every scroll, zoom and resize. */
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private changed(): void {
    const origin = Math.floor(this.scroll / BLOCK) * BLOCK;
    const start = Math.floor(this.scroll / STEP) * STEP;
    const next = {
      zoom: this.zoom, origin, from: Math.max(0, start - OVERSCAN), to: start + STEP + this.width + OVERSCAN,
      room: Math.ceil((this.width + STEP + 2 * OVERSCAN) / ROOM_STEP) * ROOM_STEP,
    };
    const old = this.window.get();
    if (next.zoom !== old.zoom || next.from !== old.from || next.to !== old.to) this.window.set(next);
    for (const fn of [...this.listeners]) fn();
  }

  setWidth(width: number): void {
    if (width === this.width) return;
    this.width = width;
    this.changed();
  }

  setContent(frames: number): void {
    if (frames === this.contentFrames) return;
    this.contentFrames = frames;
    this.changed();
  }

  /** `beyond` allows a position past the end, for zooming and for following the playhead there. */
  scrollTo(px: number, beyond = false): void {
    const next = beyond ? Math.max(0, px) : clamp(px, 0, Math.max(this.maxScroll, Math.min(this.position, px)));
    if (next === this.position) return;
    this.position = next;
    this.changed();
  }

  scrollBy(dx: number): void {
    this.scrollTo(this.position + dx);
  }

  /** Zooms while the frame at `anchor` (pixels from the left edge of the view) stays where it is. */
  zoomTo(zoom: number, anchor = this.defaultAnchor()): void {
    const next = clampZoom(zoom);
    if (next !== this.zoom) {
      const frame = (this.position + anchor) / this.zoom;
      this.zoom = next;
      this.position = clamp(frame * next - anchor, 0, this.maxScroll);
      this.changed();
    }
    if (store.getState().zoom !== next) store.set({ zoom: next });
  }

  /** Wheels fire more often than the screen refreshes: gathers the steps and zooms once per picture. */
  zoomBy(factor: number, anchor: number): void {
    if (this.pendingZoom) {
      this.pendingZoom = { zoom: clampZoom(this.pendingZoom.zoom * factor), anchor };
      return;
    }
    this.pendingZoom = { zoom: clampZoom(this.zoom * factor), anchor };
    requestAnimationFrame(() => {
      const pending = this.pendingZoom;
      this.pendingZoom = null;
      if (pending) this.zoomTo(pending.zoom, pending.anchor);
    });
  }

  private defaultAnchor(): number {
    const x = this.xOf(store.getState().playhead);
    return x >= 0 && x <= this.width ? x : this.width / 2;
  }

  fit(): void {
    const frames = contentEnd(store.getState().project);
    if (this.width <= 0) return;
    this.zoomTo(frames > 0 ? Math.min((this.width * 0.96) / frames, MAX_ZOOM / 4) : 4, 0);
    this.scrollTo(0);
  }

  /** Pixels from the left edge of the view. */
  xOf(frame: number): number {
    return Math.round(frame * this.zoom) - this.scroll;
  }

  /** Not rounded. */
  frameAt(clientX: number): number {
    const left = this.lanes?.getBoundingClientRect().left ?? 0;
    return (clientX - left + this.scroll) / this.zoom;
  }

  /** Whole timeline pixel under the pointer. */
  pixelAt(clientX: number): number {
    return Math.floor(clientX - (this.lanes?.getBoundingClientRect().left ?? 0)) + this.scroll;
  }

  /** Height within the track area. */
  yAt(clientY: number): number {
    return clientY - (this.lanes?.getBoundingClientRect().top ?? 0);
  }

  /** Turns the page when the frame is outside the view. */
  reveal(frame: number): void {
    const x = this.xOf(frame);
    if (this.width <= 0 || (x >= 0 && x <= this.width - 2)) return;
    this.scrollTo(frame * this.zoom - this.width * (x < 0 ? 0.5 : 0.08), true);
  }
}

export const view = new TimelineView();

/** Follows zoom changes made elsewhere, such as by a keyboard shortcut. */
export function watchZoom(): () => void {
  const check = () => {
    const { zoom } = store.getState();
    if (zoom !== view.zoom) view.zoomTo(zoom);
  };
  check();
  return store.subscribe(check);
}
