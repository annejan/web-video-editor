import type { MediaService, PictureListener, PlayerState } from '../core/contracts';
import { projectDuration } from '../core/evaluate';
import { claimPriority } from '../core/priority';
import { fpsValue, framesToSeconds } from '../core/time';
import type { Project } from '../core/types';
import { AudioPlayback } from './audio-playback';
import { Clock } from './clock';
import { Picture, type PictureDeps } from './picture';

export type TransportMedia = Pick<MediaService, 'createFrameSource' | 'openAudio' | 'status' | 'subscribe' | 'usesProxy'>;

/**
 * Seconds before a cut at which the next clip's decoder is opened. Many files have a key frame only every 250 pictures,
 * and all of those may have to be decoded before the first one that is wanted.
 */
const LOOK_AHEAD = 4;
/** Milliseconds that the playhead must rest before the clips after it are opened, for whoever is about to look at a cut. */
const REST = 500;
/** Playback starts without its first picture if that takes longer than this. */
const FIRST_PICTURE_TIMEOUT = 700;
/** Milliseconds between looks at the clock when the browser gives no animation frames. */
const SLOW_TICK = 250;

/** Play, pause and seek for one project. The monitors wrap it: one around the store, one around a single file. */
export class Transport {
  private state: PlayerState = { playing: false, rate: 1, frame: 0, dropped: 0 };
  private readonly listeners = new Set<() => void>();
  private readonly picture: Picture;
  private readonly audio: AudioPlayback;
  private readonly unsubscribeMedia: () => void;
  private assetStates = '';
  /** Which assets have a proxy in use. */
  private proxies = '';
  private clock: Clock | null = null;
  /** Goes up at every start, stop and jump, so that a start still waiting for data notices it is out of date. */
  private session = 0;
  private raf = 0;
  private resting: ReturnType<typeof setTimeout> | undefined;
  private interval: ReturnType<typeof setInterval> | null = null;
  private lastTick = 0;
  private lastDrawn: number | null = null;
  private lastRequested: number | null = null;
  /** Gives back the priority over work in the background. Only while it plays. */
  private endPriority: (() => void) | null = null;
  /** Playback does not stop at the last clip. */
  private endless = false;

  constructor(
    private readonly media: TransportMedia,
    createCompositor: PictureDeps['createCompositor'],
    private project: Project,
    /** Told of every change of position, before the listeners. */
    private readonly onMove: (frame: number) => void = () => {},
  ) {
    this.picture = new Picture({ media, createCompositor }, (frame, late) => this.drawn(frame, late));
    this.audio = new AudioPlayback(media);
    this.assetStates = this.describeAssets();
    this.proxies = this.describeProxies();
    this.unsubscribeMedia = media.subscribe(() => this.mediaChanged());
  }

  getState(): PlayerState {
    return this.state;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  attach(canvas: HTMLCanvasElement | null): void {
    this.picture.attach(canvas);
    if (canvas) this.refresh();
  }

  setQuality(scale: number): void {
    this.picture.setQuality(scale);
  }

  watch(listener: PictureListener | null): void {
    this.picture.watch(listener);
  }

  setVolume(volume: number): void {
    this.audio.setVolume(volume);
  }

  setRecording(mode: { silent: boolean } | null): void {
    this.endless = mode !== null;
    this.audio.setSilent(mode?.silent ?? false);
  }

  position(): { heard: number; sent: number } | null {
    if (!this.clock) return null;
    const heard = this.clock.now();
    return { heard, sent: this.audio.sent() ?? heard };
  }

  levels(): [number, number] {
    return this.audio.levels();
  }

  setProject(project: Project): void {
    if (project === this.project) return;
    const old = this.project;
    this.project = project;
    this.assetStates = this.describeAssets();
    this.proxies = this.describeProxies();
    if (project.id !== old.id) {
      this.pause();
      this.emit();
    }
    if (!this.state.playing) {
      this.refresh();
    } else if (fpsValue(project.settings.fps) !== fpsValue(old.settings.fps)) {
      void this.run(framesToSeconds(this.state.frame, old.settings.fps), this.state.rate);
    } else {
      this.audio.update(project);
      this.lastRequested = null;
    }
  }

  async play(rate = 1): Promise<void> {
    if (!Number.isFinite(rate) || rate === 0) return this.pause();
    const last = this.endless ? Infinity : projectDuration(this.project) - 1;
    if (last < 0) return;
    if (this.state.playing && this.state.rate === rate) return;
    const { fps } = this.project.settings;
    let from = this.clock ? this.clock.now() : framesToSeconds(this.state.frame, fps);
    if (!this.state.playing) {
      if (rate > 0 && this.state.frame >= last) from = 0;
      if (rate < 0 && (this.state.frame <= 0 || this.state.frame > last)) from = framesToSeconds(last + 1, fps);
      this.update({ dropped: 0 });
    }
    await this.run(Math.max(0, from), rate);
  }

  pause(): void {
    if (this.state.playing) this.stopAt(this.state.frame);
  }

  toggle(): void {
    if (this.state.playing) this.pause();
    else void this.play(1);
  }

  seek(frame: number): void {
    const target = Math.max(0, Math.round(Number.isFinite(frame) ? frame : 0));
    if (this.state.playing) {
      const { rate } = this.state;
      // Backwards, playback starts at the end of the frame asked for.
      void this.run(framesToSeconds(rate < 0 ? target + 1 : target, this.project.settings.fps), rate);
    } else {
      this.move(target);
      this.refresh();
    }
  }

  refresh(): void {
    if (this.state.playing) this.lastRequested = null;
    else this.showStill();
  }

  /** Draws the current frame and resolves when it is there. */
  redraw(): Promise<void> {
    return this.picture.request(this.project, this.state.frame);
  }

  dispose(): void {
    this.session++;
    this.stopLoop();
    this.releasePriority();
    clearTimeout(this.resting);
    this.unsubscribeMedia();
    this.listeners.clear();
    this.audio.dispose();
    this.picture.dispose();
  }

  private async run(from: number, rate: number): Promise<void> {
    const session = ++this.session;
    this.stopLoop();
    clearTimeout(this.resting);
    const { fps } = this.project.settings;
    // Backwards, the frame that ends at `from` comes first.
    const position = (from * fps.num) / fps.den;
    const frame = Math.max(0, rate > 0 ? Math.floor(position + 1e-4) : Math.ceil(position - 1e-4) - 1);
    this.lastDrawn = null;
    this.lastRequested = frame;
    this.update({ playing: true, rate });
    this.move(frame);
    const picture = Promise.race([
      this.picture.request(this.project, frame, this.lookAhead(rate), rate, true),
      new Promise<void>((resolve) => setTimeout(resolve, FIRST_PICTURE_TIMEOUT)),
    ]);
    // Browsers allow sound only from within a click or key press, so this comes before any await.
    let sound = false;
    if (rate === 1) sound = await this.audio.start(this.project, from, picture);
    else this.audio.stop();
    await picture;
    if (session !== this.session) return;
    const clock = sound ? new Clock(() => this.audio.time()) : new Clock(null, from, rate);
    this.clock = clock;
    this.startLoop();
    // The picture has not waited for a slow sound device. The sound joins in from where playback is by then.
    if (rate === 1 && !sound) {
      this.audio.whenAwake(() => {
        if (session === this.session) void this.run(clock.now(), rate);
      });
    }
  }

  private startLoop(): void {
    let missing = 0;
    const tick = () => {
      // Nobody sees the picture, so nothing is being skipped. Once may also be a page that was busy.
      if (missing > 1) this.lastDrawn = null;
      this.tick();
    };
    const step = () => {
      this.raf = requestAnimationFrame(step);
      tick();
      missing = 0;
    };
    this.raf = requestAnimationFrame(step);
    // A hidden or covered page gets no animation frames, but its sound plays on and has to stop at the end.
    this.interval = setInterval(() => {
      if (performance.now() - this.lastTick < SLOW_TICK - 50) return;
      missing++;
      tick();
    }, SLOW_TICK);
  }

  private stopLoop(): void {
    cancelAnimationFrame(this.raf);
    if (this.interval !== null) clearInterval(this.interval);
    this.interval = null;
    this.clock = null;
  }

  private tick(): void {
    if (!this.clock) return;
    this.lastTick = performance.now();
    const { rate } = this.state;
    const { fps } = this.project.settings;
    const duration = projectDuration(this.project);
    const position = (this.clock.now() * fps.num) / fps.den;
    if (rate > 0 && position >= duration && !this.endless) return this.stopAt(Math.max(0, duration - 1));
    if (rate < 0 && position <= 0) return this.stopAt(0);
    // Never against the direction of play: the time source is corrected now and then, by the sound device for example.
    const { frame: shown } = this.state;
    const due = Math.floor(position + 1e-4);
    const frame = rate > 0 ? Math.max(shown, due) : Math.min(shown, Math.max(0, due));
    this.move(frame);
    if (document.hidden) this.lastDrawn = null;
    // A listener may have stopped playback.
    if (!this.clock || frame === this.lastRequested || document.hidden) return;
    this.lastRequested = frame;
    void this.picture.request(this.project, frame, this.lookAhead(rate), rate);
  }

  private lookAhead(rate: number): number {
    const frames = LOOK_AHEAD * fpsValue(this.project.settings.fps) * Math.abs(rate);
    return Math.sign(rate) * Math.max(1, Math.ceil(frames));
  }

  private stopAt(frame: number): void {
    this.session++;
    this.stopLoop();
    this.audio.stop();
    this.update({ playing: false, rate: 1 });
    this.move(frame);
    this.showStill();
  }

  private showStill(): void {
    void this.picture.request(this.project, this.state.frame);
    clearTimeout(this.resting);
    this.resting = setTimeout(() => void this.picture.request(this.project, this.state.frame, this.lookAhead(1), 0, false), REST);
  }

  private drawn(frame: number, late: boolean): void {
    if (!this.state.playing) return;
    // After a start, a jump or a visit to another tab the first right picture may take a moment.
    if (this.lastDrawn === null && late) return;
    const skipped = (this.lastDrawn === null ? 0 : frame - this.lastDrawn - 1) + (late ? 1 : 0);
    this.lastDrawn = frame;
    // Faster playback leaves out frames on purpose.
    if (skipped > 0 && this.state.rate === 1 && this.clock) this.update({ dropped: this.state.dropped + skipped });
  }

  private move(frame: number): void {
    if (frame === this.state.frame) return;
    this.state = { ...this.state, frame };
    this.onMove(frame);
    this.emit();
  }

  private update(patch: Partial<PlayerState>): void {
    this.state = { ...this.state, ...patch };
    if (this.state.playing) this.endPriority ??= claimPriority();
    else this.releasePriority();
    this.emit();
  }

  private releasePriority(): void {
    this.endPriority?.();
    this.endPriority = null;
  }

  private emit(): void {
    for (const fn of [...this.listeners]) fn();
  }

  private describeAssets(): string {
    return Object.keys(this.project.assets).map((id) => this.media.status(id)).join();
  }

  private describeProxies(): string {
    return Object.keys(this.project.assets).filter((id) => this.media.usesProxy(id)).join();
  }

  /** The media module also reports thumbnails and waveforms, which do not concern the picture. */
  private mediaChanged(): void {
    const states = this.describeAssets();
    const proxies = this.describeProxies();
    if (states === this.assetStates && proxies === this.proxies) return;
    if (states !== this.assetStates) this.audio.retry();
    this.assetStates = states;
    this.proxies = proxies;
    this.refresh();
  }
}
