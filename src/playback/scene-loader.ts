import type { DecodedFrame, FrameSource, Pace, Scene } from '../core/contracts';
import { evaluateScene } from '../core/evaluate';
import { fpsValue } from '../core/time';
import type { Project } from '../core/types';
import { layersOf, streamKeys, upcomingStreams } from './cuts';

/** Clips that appear within this many seconds are always opened… */
const NEAR = 0.8;
/** …and later ones as long as no more than this many decoders are waiting for their turn. */
const MAX_WAITING = 4;

export interface LoadedScene {
  scene: Scene;
  /** By layer key. */
  frames: ReadonlyMap<string, DecodedFrame>;
  /** Still images that appear within the look-ahead, by asset id, the nearest first. */
  upcoming: ReadonlyMap<string, DecodedFrame>;
  /** A layer shows an older picture, because the right one was not there in time. */
  late: boolean;
}

export interface LoadOptions {
  /**
   * Number of frames in which clips that appear have their decoder opened beforehand; negative for playing backwards.
   */
  lookAhead?: number;
  /** Frames from this load to the next one: 1 by default, more for faster playback and negative backwards. */
  rate?: number;
  /** The speed of playback in real time, where a picture from close by is better than a late one; 0 when it rests. */
  live?: number;
  latestOnly?: boolean;
  /** Milliseconds after which a layer that already has a picture is drawn with that one again. */
  patience?: number;
  /** Once aborted, pictures from close by will do. */
  hurry?: AbortSignal;
  /** The pictures may come from proxies. */
  preview?: boolean;
  /** Hears of layers that have no picture; without it they are left out silently. */
  onMissing?: (assetId: string, sourceTime: number, error: unknown) => void;
}

/** Gets everything the compositor needs for a frame, and keeps just those decoders open that are of use. */
export class SceneLoader {
  /** Keys of the decoders in use or prepared. */
  private open: ReadonlySet<string> = new Set();
  /** The last picture of each stream. */
  private readonly shown = new Map<string, DecodedFrame>();
  /** Still images that have been opened ahead of their clips, by stream key. */
  private readonly stills = new Map<string, DecodedFrame>();

  constructor(private readonly source: FrameSource) {}

  /** The pictures stay valid until the next load(). */
  async load(project: Project, frame: number, options: LoadOptions = {}): Promise<LoadedScene> {
    const { lookAhead = 0, rate = 1, live, latestOnly = false, patience, hurry, preview = false, onMissing } = options;
    const scene = evaluateScene(project, frame);
    const layers = mediaLayers(project, scene);
    const keep = new Set(layers.map((l) => l.streamKey));
    const upcoming = new Map<string, DecodedFrame>();
    const fps = fpsValue(project.settings.fps);
    const paceOf = (step: number): Pace => ({ step: step * rate, ...(live !== undefined && { live: step * live * fps }) });
    if (lookAhead !== 0) {
      const near = NEAR * fps;
      for (const { key, assetId, still, time, step } of upcomingStreams(project, frame, lookAhead, near, MAX_WAITING)) {
        const opened = this.stills.get(key);
        if (opened) upcoming.set(assetId, opened);
        if (!keep.has(key) && !this.open.has(key)) {
          if (still) void this.openStill(key, assetId, time);
          else this.source.prepare({ assetId, streamKey: key, time, pace: paceOf(step), preview });
        }
        keep.add(key);
      }
    }
    this.source.retain(keep);
    this.open = keep;
    for (const key of this.shown.keys()) if (!keep.has(key)) this.shown.delete(key);
    for (const key of this.stills.keys()) if (!keep.has(key)) this.stills.delete(key);

    const frames = new Map<string, DecodedFrame>();
    let late = false;
    await Promise.all(layers.map(async ({ key, streamKey, content: { assetId, sourceTime, step } }) => {
      let picture: DecodedFrame | null = null;
      let reason: unknown = null;
      try {
        const wanted = this.source.get({
          assetId, streamKey, time: sourceTime, latestOnly, preview, ...(hurry && { hurry }),
          // Without a look-ahead nobody knows what comes next.
          ...(lookAhead !== 0 && step !== undefined && { pace: paceOf(step) }),
        });
        const before = this.shown.get(streamKey);
        if (before && patience !== undefined) {
          const answer = await Promise.race([wanted, timeout(patience)]);
          if (answer === 'late') {
            late = true;
            picture = before;
            // For the next load, should that be late as well.
            void wanted.then((frame) => { if (frame && this.open.has(streamKey)) this.shown.set(streamKey, frame); }, () => {});
          } else {
            picture = answer;
          }
        } else {
          picture = await wanted;
        }
      } catch (error) {
        reason = error;
      }
      if (picture) {
        if (picture.standIn) late = true;
        frames.set(key, picture);
        this.shown.set(streamKey, picture);
      } else {
        this.shown.delete(streamKey);
        onMissing?.(assetId, sourceTime, reason);
      }
    }));
    return { scene, frames, upcoming, late };
  }

  /**
   * The pictures of a scene from load() with those of the originals in the place of proxies. Null if there is nothing to
   * replace, or not all of them could be had, for example because the next load() came first.
   */
  async sharpen(project: Project, { scene, frames }: Pick<LoadedScene, 'scene' | 'frames'>): Promise<ReadonlyMap<string, DecodedFrame> | null> {
    const small = mediaLayers(project, scene).filter(({ key }) => frames.get(key)?.proxy);
    if (small.length === 0) return null;
    const sharp = await Promise.all(small.map(async ({ key, streamKey, content: { assetId, sourceTime } }) => {
      const picture = await this.source.get({ assetId, streamKey, time: sourceTime }).catch(() => null);
      return picture && ([key, picture] as const);
    }));
    const all = sharp.filter((entry) => entry !== null);
    return all.length === small.length ? new Map([...frames, ...all]) : null;
  }

  private async openStill(key: string, assetId: string, time: number): Promise<void> {
    // What is wrong with the file is reported when its clip is to be shown.
    const picture = await this.source.get({ assetId, streamKey: key, time }).catch(() => null);
    if (picture && this.open.has(key)) this.stills.set(key, picture);
  }

  dispose(): void {
    this.source.dispose();
  }
}

const mediaLayers = (project: Project, scene: Scene) => {
  const streams = streamKeys(project);
  return layersOf(scene.nodes).flatMap(({ key, content }) =>
    (content.kind === 'media' ? [{ key, streamKey: streams.get(key) ?? key, content }] : []));
};

const timeout = (ms: number): Promise<'late'> => new Promise((resolve) => setTimeout(resolve, ms, 'late'));
