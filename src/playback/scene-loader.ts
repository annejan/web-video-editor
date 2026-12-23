import type { DecodedFrame, FrameSource, Scene } from '../core/contracts';
import { evaluateScene } from '../core/evaluate';
import type { Project } from '../core/types';
import { layersOf, upcomingStreams } from './cuts';

export interface LoadedScene {
  scene: Scene;
  frames: ReadonlyMap<string, DecodedFrame>;
}

/** Gets everything the compositor needs for a frame, and keeps just those decoders open that are of use. */
export class SceneLoader {
  /** Keys of the decoders in use or prepared. */
  private open: ReadonlySet<string> = new Set();

  constructor(private readonly source: FrameSource) {}

  /**
   * The pictures stay valid until the next load(). `lookAhead` is the number of frames in which clips that appear
   * have their decoder opened beforehand; negative for playing backwards. `onMissing` hears of layers that have
   * no picture; without it they are left out silently.
   */
  async load(
    project: Project, frame: number, lookAhead: number, latestOnly: boolean,
    onMissing?: (assetId: string, sourceTime: number, error: unknown) => void,
  ): Promise<LoadedScene> {
    const scene = evaluateScene(project, frame);
    const layers = layersOf(scene.nodes);
    const keep = new Set(layers.filter((l) => l.content.kind === 'media').map((l) => l.key));
    if (lookAhead !== 0) {
      for (const { key, assetId, time } of upcomingStreams(project, frame, lookAhead)) {
        if (!keep.has(key) && !this.open.has(key)) this.source.prepare({ assetId, streamKey: key, time });
        keep.add(key);
      }
    }
    this.source.retain(keep);
    this.open = keep;

    const frames = new Map<string, DecodedFrame>();
    await Promise.all(layers.map(async ({ key, content }) => {
      if (content.kind !== 'media') return;
      const { assetId, sourceTime } = content;
      let picture: DecodedFrame | null = null;
      let reason: unknown = null;
      try {
        picture = await this.source.get({ assetId, streamKey: key, time: sourceTime, latestOnly });
      } catch (error) {
        reason = error;
      }
      if (picture) frames.set(key, picture);
      else onMissing?.(assetId, sourceTime, reason);
    }));
    return { scene, frames };
  }

  dispose(): void {
    this.source.dispose();
  }
}
