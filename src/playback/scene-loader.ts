import type { DecodedFrame, FrameSource, Scene } from '../core/contracts';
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
  latestOnly?: boolean;
  /** Milliseconds after which a layer that already has a picture is drawn with that one again. */
  patience?: number;
  /** Once aborted, pictures from close by will do. */
  hurry?: AbortSignal;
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
    const { lookAhead = 0, latestOnly = false, patience, hurry, onMissing } = options;
    const scene = evaluateScene(project, frame);
    const streams = streamKeys(project);
    const layers = layersOf(scene.nodes).flatMap(({ key, content }) =>
      (content.kind === 'media' ? [{ key, streamKey: streams.get(key) ?? key, content }] : []));
    const keep = new Set(layers.map((l) => l.streamKey));
    const upcoming = new Map<string, DecodedFrame>();
    if (lookAhead !== 0) {
      const near = NEAR * fpsValue(project.settings.fps);
      for (const { key, assetId, still, time } of upcomingStreams(project, frame, lookAhead, near, MAX_WAITING)) {
        const opened = this.stills.get(key);
        if (opened) upcoming.set(assetId, opened);
        if (!keep.has(key) && !this.open.has(key)) {
          if (still) void this.openStill(key, assetId, time);
          else this.source.prepare({ assetId, streamKey: key, time });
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
    await Promise.all(layers.map(async ({ key, streamKey, content: { assetId, sourceTime } }) => {
      let picture: DecodedFrame | null = null;
      let reason: unknown = null;
      try {
        const wanted = this.source.get({ assetId, streamKey, time: sourceTime, latestOnly, ...(hurry && { hurry }) });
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
        frames.set(key, picture);
        this.shown.set(streamKey, picture);
      } else {
        this.shown.delete(streamKey);
        onMissing?.(assetId, sourceTime, reason);
      }
    }));
    return { scene, frames, upcoming, late };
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

const timeout = (ms: number): Promise<'late'> => new Promise((resolve) => setTimeout(resolve, ms, 'late'));
