import type { Compositor, MediaService } from '../core/contracts';
import type { Project } from '../core/types';
import { SceneLoader } from './scene-loader';

export interface PictureDeps {
  media: Pick<MediaService, 'createFrameSource'>;
  createCompositor(canvas: HTMLCanvasElement): Compositor;
}

interface Request {
  project: Project;
  frame: number;
  /** Frames around the request whose clips should be opened already; negative when playing backwards. */
  lookAhead: number;
}

/**
 * Draws single frames of the project on a canvas. One at a time: whatever is asked for during a drawing replaces
 * what was waiting, so that it never falls behind and always ends on the last request.
 */
export class Picture {
  private canvas: HTMLCanvasElement | null = null;
  private compositor: Compositor | null = null;
  private loader: SceneLoader | null = null;
  private quality = 1;
  private size = '';
  private waiting: Request | null = null;
  private last: Request | null = null;
  private busy = false;
  private idle: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(private readonly deps: PictureDeps, private readonly onDrawn: (frame: number) => void) {}

  attach(canvas: HTMLCanvasElement | null): void {
    if (canvas === this.canvas) return;
    this.compositor?.dispose();
    this.compositor = null;
    this.canvas = canvas;
    this.size = '';
    if (!canvas) return;
    this.compositor = this.deps.createCompositor(canvas);
    this.repeat();
  }

  setQuality(scale: number): void {
    if (scale === this.quality) return;
    this.quality = scale;
    this.repeat();
  }

  /** Resolves when nothing is left to draw. */
  request(project: Project, frame: number, lookAhead = 0): Promise<void> {
    this.waiting = { project, frame, lookAhead };
    this.last = this.waiting;
    if (!this.busy && !this.disposed) {
      this.busy = true;
      this.idle = this.run();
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
    if (this.last) void this.request(this.last.project, this.last.frame, this.last.lookAhead);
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

  private async draw({ project, frame, lookAhead }: Request): Promise<void> {
    this.loader ??= new SceneLoader(this.deps.media.createFrameSource());
    // Missing or damaged files leave their layer empty; the media module reports the state of the file.
    const { scene, frames, upcoming } = await this.loader.load(project, frame, lookAhead, true);
    const { compositor } = this;
    if (!compositor || this.disposed) return;
    const { width, height } = project.settings;
    const w = Math.max(1, Math.round(width * this.quality));
    const h = Math.max(1, Math.round(height * this.quality));
    if (this.size !== `${w}x${h}`) {
      compositor.setSize(w, h);
      this.size = `${w}x${h}`;
    }
    compositor.render(scene, frames, upcoming);
    this.onDrawn(frame);
  }
}
