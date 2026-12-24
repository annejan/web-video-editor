/** Textures of the layers' own pictures: decoded frames and drawn titles, kept for as long as they are in use. */
import type { DecodedFrame } from '../core/contracts';
import type { TitleStyle } from '../core/types';
import type { Size } from './geometry';
import { type Gl, KEEP_RENDERS, type Tex } from './gl';
import { cropTo, drawPicture, type Picture } from './picture';
import { longestPart, type Region } from './region';
import { drawTitle, layoutTitle, type TitleLayout, type TitleRaster, titleRaster } from './titles';

type Image = DecodedFrame['image'];

interface FrameEntry {
  tex: Tex;
  assetId: string;
  timestamp: number;
  /** Of the small copy, not of the original. */
  proxy: boolean;
  lastUsed: number;
}

interface StillEntry {
  tex: Tex;
  image: Image;
  /** Rows that are on the graphics card. */
  rows: number;
  lastUsed: number;
}

interface TitleEntry {
  /** The title as text, for comparing. */
  signature: string;
  layout: TitleLayout;
  parity: string;
  raster: TitleRaster;
  /** The title in squares of TILE texels, or as a whole; by index. Null: nothing to see there. */
  tiles: Map<number, { tex: Tex | null; lastUsed: number }>;
  lastUsed: number;
}

/** Side of the pieces in which a title is drawn that is too large for one texture. */
const TILE = 1024;
/** Pixels of a still that are uploaded in one go when it is prepared. */
const UPLOAD_PIXELS = 400_000;
/** Milliseconds per million pixels of the whole picture: if two rows take longer, they cost as much as all of it. */
const SLOW_ROW = 0.5;

/** Pixel size of an image as it is stored; 0 once it has been closed. */
function storedSize(image: Image): Size {
  return 'displayWidth' in image
    ? { width: image.visibleRect?.width ?? 0, height: image.visibleRect?.height ?? 0 }
    : { width: image.width, height: image.height };
}

/** Whether every browser makes a texture of storedSize(): Firefox takes the display size where pixels are not square. */
function hasSquarePixels(image: Image): boolean {
  return !('displayWidth' in image)
    || (image.displayWidth === image.visibleRect?.width && image.displayHeight === image.visibleRect.height);
}

export class SourceTextures {
  /** By layer key. */
  private readonly frames = new Map<string, FrameEntry>();
  /** By asset id: all clips of a photo share its texture. */
  private readonly stills = new Map<string, StillEntry>();
  /** By layer key. */
  private readonly titles = new Map<string, TitleEntry>();
  /** Whether part of a picture can be uploaded for part of the time. Firefox converts all of it for every call. */
  private inPieces: boolean | null = null;

  constructor(private readonly gl: Gl) {}

  /** Frees what has not been drawn for a while. */
  collect(): void {
    const old = (entry: { lastUsed: number }) => this.gl.now - entry.lastUsed > KEEP_RENDERS;
    for (const cache of [this.frames, this.stills]) {
      for (const [key, entry] of cache) {
        if (!old(entry)) continue;
        this.free(entry.tex);
        cache.delete(key);
      }
    }
    for (const [key, entry] of this.titles) {
      for (const [index, tile] of entry.tiles) {
        if (!old(tile)) continue;
        this.free(tile.tex);
        entry.tiles.delete(index);
      }
      if (old(entry)) this.titles.delete(key);
    }
  }

  /** Null when the frame is missing or was closed before it could be uploaded. */
  frame(
    key: string, assetId: string, still: boolean, frame: DecodedFrame | undefined,
  ): Pick<Picture, 'tex' | 'rotation' | 'box'> | null {
    const tex = still ? frame && this.still(assetId, frame.image) : this.moving(key, assetId, frame);
    return tex && frame ? { tex, rotation: frame.rotation, box: { width: frame.width, height: frame.height } } : null;
  }

  /** Uploads a piece of a still that will be drawn soon. True when there is nothing left to do. */
  prepare(assetId: string, image: Image): boolean {
    const { width, height } = storedSize(image);
    const largest = this.gl.maxTextureSize;
    // Pictures that have to be made smaller first cannot be done in pieces.
    if (width < 1 || height < 1 || width > largest || height > largest) return true;
    let entry = this.stills.get(assetId);
    if (entry?.image !== image) {
      if (entry) this.stills.delete(assetId);
      entry = { tex: entry?.tex ?? this.idleTexture(), image, rows: 0, lastUsed: 0 };
      if (entry.tex.width !== width || entry.tex.height !== height) this.gl.allocate(entry.tex, width, height);
      this.stills.set(assetId, entry);
    }
    entry.lastUsed = this.gl.now;
    if (entry.rows >= height) return true;
    this.inPieces ??= this.tryPieces(entry);
    const rows = this.inPieces ? Math.max(1, Math.floor(UPLOAD_PIXELS / width)) : height;
    this.addRows(entry, Math.min(rows, height - entry.rows));
    return entry.rows >= height;
  }

  private addRows(entry: StillEntry, count: number): void {
    this.gl.uploadRows(entry.tex, entry.image, entry.rows, count);
    entry.rows += count;
  }

  /** Null when the picture is too small to tell. */
  private tryPieces(entry: StillEntry): boolean | null {
    const { width, height } = entry.tex;
    if (width * height < 4e6) return null;
    const start = performance.now();
    // The first call may return before its work is done; the second waits for it.
    this.addRows(entry, 1);
    this.addRows(entry, 1);
    return performance.now() - start < (SLOW_ROW * width * height) / 1e6;
  }

  /**
   * The texture of a still that is no longer shown, or a new one. In a slide show the same memory serves for every
   * other photo; taking and freeing a hundred megabytes at each cut can hold up the whole graphics card.
   */
  private idleTexture(): Tex {
    for (const [assetId, { tex, lastUsed }] of this.stills) {
      if (this.gl.now - lastUsed < 2) continue;
      this.stills.delete(assetId);
      return tex;
    }
    return this.gl.createTexture();
  }

  /**
   * `density` is the wanted number of texels per project pixel; it is lowered when the title is too large for one
   * texture and even its part of the size `needed`, in project pixels, is. Null for a title that shows nothing.
   */
  title(key: string, title: TitleStyle, density: number, needed: Size, output: Size): TitleRaster | null {
    if (!title.text.trim() && !title.boxColor) return null;
    if (!(title.fontSize > 0) || !(density > 0)) return null;
    const signature = JSON.stringify(title);
    const parity = `${output.width % 2} ${output.height % 2}`;
    let entry = this.titles.get(key);
    const layout = entry?.signature === signature ? entry.layout : layoutTitle(title);
    const scale = this.titleScale(layout, density, needed, output);
    if (entry?.layout !== layout || entry.raster.scale !== scale || entry.parity !== parity) {
      for (const { tex } of entry?.tiles.values() ?? []) this.free(tex);
      entry = { signature, layout, parity, raster: titleRaster(layout, scale, output), tiles: new Map(), lastUsed: 0 };
      this.titles.set(key, entry);
    }
    entry.lastUsed = this.gl.now;
    return entry.raster;
  }

  /** Titles up to this size are made in one piece, and larger ones are put together up to this size. */
  largestTitle(output: Size): number {
    return Math.min(this.gl.maxTextureSize, Math.max(4096, 2 * output.width, 2 * output.height));
  }

  private titleScale(layout: TitleLayout, density: number, needed: Size, output: Size): number {
    const width = layout.width + 2 * layout.marginX;
    const height = layout.height + 2 * layout.marginY;
    // A few texels less, because the raster is rounded up.
    const side = longestPart(this.largestTitle(output)) - 4;
    if (Math.max(width, height) * density <= side) return density;
    const longest = Math.max(Math.min(width, needed.width), Math.min(height, needed.height)) * density;
    // In steps, so that a zoom does not draw it anew for every frame.
    return longest <= side ? density : density * 2 ** (Math.floor(Math.log2(side / longest) * 4) / 4);
  }

  /** The region of the title that title() was last called for with this key. */
  titlePicture(key: string, title: TitleStyle, region: Region): Picture | null {
    const entry = this.titles.get(key);
    if (!entry) return null;
    const { raster } = entry;
    const { layout } = raster;
    const box = { width: raster.width / raster.scale, height: raster.height / raster.scale };
    const frame = {
      box, content: { width: layout.width, height: layout.height },
      marginX: (box.width - layout.width) / 2, marginY: (box.height - layout.height) / 2,
    };
    const common = { rotation: 0, freeStanding: true } as const;
    if (region.width === raster.width && region.height === raster.height) {
      const tex = this.tile(entry, title, -1, { x: 0, y: 0, width: raster.width, height: raster.height });
      return tex && { ...frame, ...common, tex, target: null };
    }

    const target = this.gl.acquire(region.width, region.height, false);
    this.gl.clear(target, 0, 0, 0, 0);
    const columns = Math.ceil(raster.width / TILE);
    for (let row = Math.floor(region.y / TILE); row * TILE < region.y + region.height; row++) {
      for (let column = Math.floor(region.x / TILE); column * TILE < region.x + region.width; column++) {
        const x = column * TILE;
        const y = row * TILE;
        const size = { width: Math.min(TILE, raster.width - x), height: Math.min(TILE, raster.height - y) };
        const tex = this.tile(entry, title, row * columns + column, { x, y, ...size });
        if (!tex) continue;
        drawPicture(this.gl, target, { ...common, tex, target: null, box: size, content: size, marginX: 0, marginY: 0 },
          { a: size.width, b: 0, c: 0, d: size.height, e: x - region.x, f: y - region.y });
      }
    }
    return { ...cropTo(frame, region), ...common, tex: target, target };
  }

  dispose(): void {
    for (const { tex } of [...this.frames.values(), ...this.stills.values()]) this.free(tex);
    for (const { tiles } of this.titles.values()) for (const { tex } of tiles.values()) this.free(tex);
    this.frames.clear();
    this.stills.clear();
    this.titles.clear();
  }

  private free(tex: Tex | null): void {
    if (tex) this.gl.gl.deleteTexture(tex.handle);
  }

  private moving(key: string, assetId: string, frame: DecodedFrame | undefined): Tex | null {
    let entry = this.frames.get(key);
    if (!frame) {
      // The file may be replaced before the next frame arrives, with the same time stamp.
      if (entry) {
        this.free(entry.tex);
        this.frames.delete(key);
      }
      return null;
    }
    const proxy = frame.proxy ?? false;
    if (!entry || entry.timestamp !== frame.timestamp || entry.assetId !== assetId || entry.proxy !== proxy) {
      const size = storedSize(frame.image);
      if (size.width < 1 || size.height < 1) return null;
      entry ??= { tex: this.gl.createTexture(), assetId, timestamp: frame.timestamp, proxy, lastUsed: 0 };
      entry.assetId = assetId;
      entry.timestamp = frame.timestamp;
      entry.proxy = proxy;
      this.uploadFitting(entry.tex, frame.image, size);
      this.frames.set(key, entry);
    }
    entry.lastUsed = this.gl.now;
    return entry.tex;
  }

  private still(assetId: string, image: Image): Tex | null {
    let entry = this.stills.get(assetId);
    const same = entry?.image === image;
    if (!entry || !same || entry.rows < entry.tex.height) {
      const size = storedSize(image);
      if (size.width < 1 || size.height < 1) return null;
      entry ??= { tex: this.gl.createTexture(), image, rows: 0, lastUsed: 0 };
      if (same && entry.rows > 0) {
        this.addRows(entry, size.height - entry.rows);
      } else {
        this.uploadFitting(entry.tex, image, size);
        entry.image = image;
        entry.rows = entry.tex.height;
      }
      this.stills.set(assetId, entry);
    }
    entry.lastUsed = this.gl.now;
    return entry.tex;
  }

  private tile(entry: TitleEntry, title: TitleStyle, index: number, part: { x: number; y: number } & Size): Tex | null {
    let tile = entry.tiles.get(index);
    if (!tile) {
      const canvas = drawTitle(title, entry.raster, part);
      const tex = canvas && this.gl.createTexture();
      if (tex) this.gl.upload(tex, canvas, part.width, part.height);
      tile = { tex, lastUsed: 0 };
      entry.tiles.set(index, tile);
    }
    tile.lastUsed = this.gl.now;
    return tile.tex;
  }

  private uploadFitting(tex: Tex, image: Image, size: Size): void {
    const reduce = this.gl.maxTextureSize / Math.max(size.width, size.height);
    if (reduce >= 1) {
      this.gl.upload(tex, image, size.width, size.height, hasSquarePixels(image));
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
