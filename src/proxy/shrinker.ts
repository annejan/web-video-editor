import type { DecodedFrame, Scene } from '../core/contracts';
import { outputColorSpace, YuvConverter } from '../export/yuv-converter';
import { createCompositor } from '../render';

const KEY = 'picture';

/**
 * Makes small, upright copies of pictures. The preview's own renderer draws them, so that turned and mirrored pictures
 * and all ways to code colours come out as they do in the preview.
 */
export class Shrinker {
  private readonly canvas: OffscreenCanvas;
  private readonly compositor: ReturnType<typeof createCompositor>;
  private readonly converter: YuvConverter;
  private readonly scene: Scene;

  /** Width and height must be even. */
  constructor(width: number, height: number, codec: string) {
    this.canvas = new OffscreenCanvas(width, height);
    this.compositor = createCompositor(this.canvas);
    this.compositor.setSize(width, height);
    this.converter = new YuvConverter(width, height, outputColorSpace(codec));
    this.scene = {
      frame: 0, width, height, background: '#000000',
      nodes: [{
        kind: 'layer',
        layer: {
          clipId: KEY, key: KEY, content: { kind: 'media', assetId: KEY, sourceTime: 0, still: false },
          x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, fit: 'stretch', blend: 'normal', effects: [],
        },
      }],
    };
  }

  /** `timestamp` and `duration` in microseconds. */
  shrink(picture: DecodedFrame, timestamp: number, duration: number): VideoFrame {
    this.compositor.render(this.scene, new Map([[KEY, picture]]));
    return this.converter.convert(this.canvas, timestamp, duration);
  }

  dispose(): void {
    this.compositor.dispose();
    this.converter.dispose();
  }
}
