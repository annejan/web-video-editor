import type { Compositor, MediaService, PictureListener } from '../core/contracts';
import type { Project } from '../core/types';
import { type LoadedScene, SceneLoader } from './scene-loader';

export interface PictureDeps {
  media: Pick<MediaService, 'createFrameSource'>;
  createCompositor(canvas: HTMLCanvasElement): Compositor;
}

interface Request {
  project: Project;
  frame: number;
  /** Frames around the request whose clips should be opened already; negative when playing backwards, 0 when paused. */
  lookAhead: number;
  /** The speed of playback; 0 when paused. */
  rate: number;
  /** Not the continuation of the request before. */
  jump: boolean;
}

/** While playing, a layer whose picture takes longer than this keeps the one it has, so that the rest moves on. */
const PATIENCE = 50;
/** A drawing that takes longer than this makes way for a jump. */
const JUMP_AFTER = 250;

/**
 * Draws single frames of the project on a canvas. One at a time: whatever is asked for during a drawing replaces
 * what was waiting, so that it never falls behind and always ends on the last request.
 */
export class Picture {
  private canvas: HTMLCanvasElement | null = null;
  private compositor: Compositor | null = null;
  private loader: SceneLoader | null = null;
  private listener: PictureListener | null = null;
  private quality = 1;
  private size = '';
  private waiting: Request | null = null;
  private last: Request | null = null;
  private busy = false;
  /** Of the drawing under way. */
  private current: { since: number; hurry: AbortController; timer?: ReturnType<typeof setTimeout> } | null = null;
  private idle: Promise<void> = Promise.resolve();
  /** Goes up with every request. */
  private serial = 0;
  private disposed = false;

  constructor(private readonly deps: PictureDeps, private readonly onDrawn: (frame: number, late: boolean) => void) {}

  attach(canvas: HTMLCanvasElement | null): void {
    if (canvas === this.canvas) return;
    this.compositor?.dispose();
    this.compositor = null;
    this.canvas = canvas;
    this.size = '';
    if (!canvas) return;
    this.compositor = this.deps.createCompositor(canvas);
    this.compositor.watch(this.listener);
    this.repeat();
  }

  setQuality(scale: number): void {
    if (scale === this.quality) return;
    this.quality = scale;
    this.repeat();
  }

  watch(listener: PictureListener | null): void {
    this.listener = listener;
    this.compositor?.watch(listener);
    if (listener) this.repeat();
  }

  /** Resolves when nothing is left to draw. */
  request(project: Project, frame: number, lookAhead = 0, rate = 0, jump = lookAhead === 0): Promise<void> {
    this.serial++;
    this.waiting = { project, frame, lookAhead, rate, jump };
    this.last = this.waiting;
    if (!this.busy && !this.disposed) {
      this.busy = true;
      this.idle = this.run();
    } else if (jump && this.current) {
      const { since, hurry } = this.current;
      this.current.timer ??= setTimeout(() => hurry.abort(), Math.max(0, since + JUMP_AFTER - performance.now()));
    }
    return this.idle;
  }

  dispose(): void {
    this.disposed = true;
    this.waiting = null;
    this.attach(null);
    this.loader?.dispose();
    this.loader = null;
  }

  private repeat(): void {
    if (this.last) void this.request(this.last.project, this.last.frame, this.last.lookAhead, this.last.rate, false);
  }

  private async run(): Promise<void> {
    // Several requests in one task, such as an edit that also moves the playhead, become one drawing.
    await Promise.resolve();
    while (this.waiting && !this.disposed) {
      const request = this.waiting;
      this.waiting = null;
      try {
        if (this.compositor) await this.draw(request);
      } catch (error) {
        console.error('Drawing the preview failed:', error);
      }
    }
    this.busy = false;
  }

  private async draw({ project, frame, lookAhead, rate }: Request): Promise<void> {
    const hurry = new AbortController();
    this.current = { since: performance.now(), hurry };
    this.loader ??= new SceneLoader(this.deps.media.createFrameSource());
    // Missing or damaged files leave their layer empty; the media module reports the state of the file.
    const { scene, frames, upcoming, late } = await this.loader.load(project, frame, {
      lookAhead, rate: rate || 1, live: rate, latestOnly: true, preview: true, hurry: hurry.signal, ...(lookAhead !== 0 && { patience: PATIENCE }),
    });
    this.current = null;
    const { compositor } = this;
    if (!compositor || this.disposed) return;
    // While scrubbing, a picture from close by shows where one is. In playback it would be a flash of something else.
    if (hurry.signal.aborted && lookAhead !== 0) return;
    const { width, height } = project.settings;
    const w = Math.max(1, Math.round(width * this.quality));
    const h = Math.max(1, Math.round(height * this.quality));
    if (this.size !== `${w}x${h}`) {
      compositor.setSize(w, h);
      this.size = `${w}x${h}`;
    }
    compositor.render(scene, frames, upcoming);
    this.onDrawn(frame, late);
    const isAtRest = rate === 0 && lookAhead !== 0;
    if (isAtRest && !this.waiting) void this.sharpen(project, { scene, frames });
  }

  /** Draws the scene again from the originals of proxies, unless something else is asked for before they are there. */
  private async sharpen(project: Project, drawn: Pick<LoadedScene, 'scene' | 'frames'>): Promise<void> {
    const { serial } = this;
    const frames = await this.loader?.sharpen(project, drawn);
    if (!frames || serial !== this.serial || this.disposed) return;
    this.compositor?.render(drawn.scene, frames);
  }
}
