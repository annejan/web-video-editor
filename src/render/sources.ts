/** Textures of the layers' own pictures: decoded frames and drawn titles, kept for as long as they are in use. */
import type { DecodedFrame } from '../core/contracts';
import type { TitleStyle } from '../core/types';
import type { Size } from './geometry';
import { type Gl, KEEP_RENDERS, type Tex } from './gl';
import type { Picture } from './picture';
import { layoutTitle, rasteriseTitle, type TitleLayout } from './titles';

interface FrameEntry {
  tex: Tex;
  assetId: string;
  timestamp: number;
  lastUsed: number;
}

interface TitleEntry {
  tex: Tex;
  /** Everything the texture depends on. */
  signature: string;
  layout: TitleLayout;
  scale: number;
  lastUsed: number;
}

/** Pixel size of an image as it is stored; 0 once it has been closed. */
function storedSize(image: DecodedFrame['image']): Size {
  return 'displayWidth' in image
    ? { width: image.displayWidth, height: image.displayHeight }
    : { width: image.width, height: image.height };
}

export class SourceTextures {
  private readonly frames = new Map<string, FrameEntry>();
  private readonly titles = new Map<string, TitleEntry>();

  constructor(private readonly gl: Gl) {}

  /** Frees what has not been drawn for a while. */
  collect(): void {
    for (const cache of [this.frames, this.titles]) {
      for (const [key, entry] of cache) {
        if (this.gl.now - entry.lastUsed <= KEEP_RENDERS) continue;
        this.gl.gl.deleteTexture(entry.tex.handle);
        cache.delete(key);
      }
    }
  }

  /** Null when the frame is missing or was closed before it could be uploaded. */
  frame(key: string, assetId: string, frame: DecodedFrame | undefined): Picture | null {
    let entry = this.frames.get(key);
    if (!frame) {
      // The file may be replaced before the next frame arrives, with the same time stamp.
      if (entry) {
        this.gl.gl.deleteTexture(entry.tex.handle);
        this.frames.delete(key);
      }
      return null;
    }
    if (!entry || entry.timestamp !== frame.timestamp || entry.assetId !== assetId) {
      const size = storedSize(frame.image);
      if (size.width < 1 || size.height < 1) return null;
      entry ??= { tex: this.gl.createTexture(), assetId, timestamp: frame.timestamp, lastUsed: 0 };
      entry.assetId = assetId;
      entry.timestamp = frame.timestamp;
      this.uploadFitting(entry.tex, frame.image, size);
      this.frames.set(key, entry);
    }
    entry.lastUsed = this.gl.now;
    return {
      tex: entry.tex, target: null, rotation: frame.rotation, box: { width: frame.width, height: frame.height },
      marginX: 0, marginY: 0, freeStanding: false,
    };
  }

  /** `density` is the wanted number of texels per project pixel. Null for a title that shows nothing. */
  title(key: string, title: TitleStyle, density: number, output: Size): Picture | null {
    if (!title.text.trim() && !title.boxColor) return null;
    if (!(title.fontSize > 0) || !(density > 0)) return null;
    const signature = JSON.stringify([title, density, output.width % 2, output.height % 2]);
    let entry = this.titles.get(key);
    if (entry?.signature !== signature) {
      const layout = layoutTitle(title);
      const raster = rasteriseTitle(title, layout, density, output, this.largestTitle(output));
      const tex = entry?.tex ?? this.gl.createTexture();
      this.gl.upload(tex, raster.canvas, raster.width, raster.height);
      entry = { tex, signature, layout, scale: raster.scale, lastUsed: 0 };
      this.titles.set(key, entry);
    }
    entry.lastUsed = this.gl.now;
    const { tex, layout, scale } = entry;
    const box = { width: tex.width / scale, height: tex.height / scale };
    return {
      tex, target: null, rotation: 0, box,
      marginX: (box.width - layout.width) / 2, marginY: (box.height - layout.height) / 2, freeStanding: true,
    };
  }

  /** A strongly enlarged title is mostly outside the frame; more than this would only cost memory. */
  private largestTitle(output: Size): number {
    return Math.min(this.gl.maxTextureSize, Math.max(4096, 2 * output.width, 2 * output.height));
  }

  dispose(): void {
    for (const { tex } of [...this.frames.values(), ...this.titles.values()]) this.gl.gl.deleteTexture(tex.handle);
    this.frames.clear();
    this.titles.clear();
  }

  private uploadFitting(tex: Tex, image: DecodedFrame['image'], size: Size): void {
    const reduce = this.gl.maxTextureSize / Math.max(size.width, size.height);
    if (reduce >= 1) {
      this.gl.upload(tex, image, size.width, size.height);
      return;
    }
    const width = Math.max(1, Math.floor(size.width * reduce));
    const height = Math.max(1, Math.floor(size.height * reduce));
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser cannot scale down a large picture.');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, width, height);
    this.gl.upload(tex, canvas, width, height);
  }
}
