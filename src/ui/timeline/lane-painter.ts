import type { Asset, Id, TrackKind } from '../../core/types';
import { media } from '../../media';
import { isPlain, showsMedia } from './lane-geometry';
import type { DrawnClip } from './lane-geometry';
import { paintEdges, paintThumbnails, paintWaveform } from './paint';
import { cancelRepaint, forgetRequests, setUnfinished } from './thumbs';
import type { Painter } from './thumbs';

/** What is drawn under the clips of one track. */
export interface LaneScene {
  kind: TrackKind;
  clips: readonly DrawnClip[];
  /** Timeline pixel at the left edge of the canvas. */
  from: number;
  /** CSS pixels. */
  width: number;
  height: number;
  /** Pixels per frame. */
  zoom: number;
  fps: number;
  assets: Record<Id, Asset>;
  offline: ReadonlySet<Id>;
  selection: ReadonlySet<Id>;
  /** Clips in the hand, which are drawn a little transparent like the rest of them. */
  faded: ReadonlySet<Id>;
}

const FADED = 0.82;
const RADIUS = 3;
const OFFLINE = '#7d2530';
/** The clips' elements end one pixel below what is drawn in them. */
const HIDDEN = 1;

let theme: Record<'video' | 'audio' | 'title' | 'accent', string> | null = null;

function readTheme(canvas: HTMLElement) {
  const style = getComputedStyle(canvas);
  const read = (name: string) => style.getPropertyValue(name).trim();
  return { video: read('--track-video'), audio: read('--track-audio'), title: read('--track-title'), accent: read('--accent') };
}

/**
 * Draws the pictures and waveforms of one track, and the clips that are too narrow for an element, into one canvas. A
 * canvas for every clip kept the GPU process busy with making and dropping them all the time while zooming.
 */
export class LanePainter {
  private scene: LaneScene | null = null;
  private clips = new Map<Id, { painter: Painter; drawn: DrawnClip }>();

  constructor(private readonly canvas: HTMLCanvasElement) {}

  draw(scene: LaneScene): void {
    this.scene = scene;
    const ctx = this.context(scene);
    if (!ctx) return;
    ctx.clearRect(0, 0, scene.width, scene.height);
    forgetRequests(new Set([...this.clips.values()].map((c) => c.painter)));
    const before = this.clips;
    this.clips = new Map();
    for (const drawn of scene.clips) {
      if (!showsMedia(drawn, scene.assets, scene.offline)) continue;
      const { id } = drawn.clip;
      this.clips.set(id, { drawn, painter: before.get(id)?.painter ?? { repaint: () => this.repaint(id) } });
      before.delete(id);
    }
    for (const { painter } of before.values()) {
      cancelRepaint(painter);
      setUnfinished(painter, false);
    }
    for (const { drawn, painter } of this.clips.values()) this.paintClip(ctx, scene, drawn, painter);
    this.paintPlain(ctx, scene);
  }

  dispose(): void {
    forgetRequests(new Set([...this.clips.values()].map((c) => c.painter)));
    for (const { painter } of this.clips.values()) {
      cancelRepaint(painter);
      setUnfinished(painter, false);
    }
    this.clips.clear();
    this.scene = null;
  }

  /** A picture or more of the waveform has come: only that clip is drawn again. */
  private repaint(id: Id): void {
    const { scene } = this;
    const entry = this.clips.get(id);
    const ctx = scene && this.canvas.getContext('2d');
    if (!entry || !ctx) return;
    forgetRequests(new Set([entry.painter]));
    this.paintClip(ctx, scene, entry.drawn, entry.painter);
  }

  private context({ width, height }: LaneScene): CanvasRenderingContext2D | null {
    const { canvas } = this;
    const ratio = devicePixelRatio || 1;
    const w = Math.max(1, Math.round(width * ratio));
    const h = Math.max(1, Math.round(height * ratio));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext('2d');
    ctx?.setTransform(ratio, 0, 0, ratio, 0, 0);
    theme ??= readTheme(canvas);
    return ctx;
  }

  private paintClip(ctx: CanvasRenderingContext2D, scene: LaneScene, { clip, start, left, right }: DrawnClip, painter: Painter): void {
    const asset = clip.kind === 'media' ? scene.assets[clip.assetId] : undefined;
    if (clip.kind !== 'media' || !asset) return;
    const { kind, height, zoom, fps } = scene;
    const width = right - left;
    ctx.save();
    ctx.translate(left - scene.from, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.beginPath();
    ctx.roundRect(0, 0, width, height, RADIUS);
    ctx.clip();
    ctx.fillStyle = theme![kind];
    ctx.fillRect(0, 0, width, height);
    const area = { width, height: height + HIDDEN, offset: left - start, zoom, fps };
    if (kind === 'video') {
      if (asset.video) paintThumbnails(ctx, painter, clip, asset, area);
      paintEdges(ctx, clip, area);
      setUnfinished(painter, media.status(asset.id) !== 'ready');
    } else {
      setUnfinished(painter, !paintWaveform(ctx, clip, asset, area));
    }
    if (scene.faded.has(clip.id)) {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = `rgba(0, 0, 0, ${1 - FADED})`;
      ctx.fillRect(0, 0, width, height);
    }
    ctx.restore();
  }

  private paintPlain(ctx: CanvasRenderingContext2D, { clips, from, height, kind, offline, selection, faded }: LaneScene): void {
    let done = -1;
    let last = '';
    for (const drawn of clips) {
      if (!isPlain(drawn)) continue;
      const { clip, start, end, left, right } = drawn;
      const colour = selection.has(clip.id) ? theme!.accent
        : clip.kind === 'color' ? clip.color
          : clip.kind === 'title' ? theme!.title
            : offline.has(clip.assetId) ? OFFLINE : theme![kind];
      // Many clips can share a pixel.
      if (right <= done && colour === last) continue;
      done = right;
      last = colour;
      ctx.globalAlpha = faded.has(clip.id) ? FADED : 1;
      ctx.fillStyle = colour;
      ctx.fillRect(left - from, 0, right - left, height);
      if (end - start > 2 && left === start) {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
        ctx.fillRect(left - from, 0, 1, height);
      }
    }
    ctx.globalAlpha = 1;
  }
}
