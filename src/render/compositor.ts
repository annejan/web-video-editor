/** Draws a scene: every layer's picture through its effects into the frame, bottom to top. */
import type { Compositor, DecodedFrame, PictureListener, Scene, SceneLayer, SceneNode } from '../core/contracts';
import { activeEffects, applyEffects, neededArea } from './effects';
import { fitBox, parseHex, placeBox, type Size } from './geometry';
import { Gl, type Target } from './gl';
import { cropTo, drawPicture, type Picture, placePicture, releasePicture, resample } from './picture';
import { FrameProbe } from './probe';
import { type Area, chooseRegion, type Region, visibleArea } from './region';
import { BLEND_INDEX, PRESENT_FRAGMENT, TRANSITION_FRAGMENT, TRANSITION_INDEX } from './shaders';
import { SourceTextures } from './sources';
import { subtitleLayer } from './subtitles';
import { ColourTables } from './tables';

type Frames = ReadonlyMap<string, DecodedFrame>;

/** Largest intermediate picture, in pixels. Only strongly enlarged clips with effects get there. */
const MAX_EFFECT_PIXELS = 4096 * 4096;
/** Milliseconds that a render may spend on the pictures of later ones. */
const PREPARE_TIME = 6;

/** Everything that lives in the graphics context and has to be made again after it was lost. */
interface Resources {
  gl: Gl;
  sources: SourceTextures;
  tables: ColourTables;
  /** Only while somebody watches. */
  probe: FrameProbe | null;
}

export function createCompositor(canvas: HTMLCanvasElement | OffscreenCanvas): Compositor {
  return new WebGLCompositor(canvas);
}

class WebGLCompositor implements Compositor {
  private readonly context: WebGL2RenderingContext;
  private resources: Resources | null = null;
  private last: { scene: Scene; frames: Frames } | null = null;
  private listener: PictureListener | null = null;
  private disposed = false;

  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
    const context = canvas.getContext('webgl2', {
      // Opaque, so that a VideoFrame made from the canvas has no alpha for the encoder to stumble over.
      alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    }) as WebGL2RenderingContext | null;
    if (!context) throw new Error('This browser cannot use WebGL 2, which is needed to draw the video.');
    this.context = context;
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
  }

  get contextLost(): boolean {
    return this.context.isContextLost();
  }

  setSize(width: number, height: number): void {
    const limit = this.context.isContextLost() ? Infinity : (this.context.getParameter(this.context.MAX_TEXTURE_SIZE) as number);
    const w = Math.max(1, Math.min(limit, Math.round(width)));
    const h = Math.max(1, Math.min(limit, Math.round(height)));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  render(scene: Scene, frames: Frames, upcoming?: Frames): void {
    if (this.disposed) return;
    this.last = { scene, frames };
    if (this.context.isContextLost()) return;
    this.resources ??= this.createResources();
    const { gl, sources, tables } = this.resources;
    gl.beginRender();
    sources.collect();
    tables.collect();

    const frame = gl.acquire(this.canvas.width, this.canvas.height, false);
    gl.clear(frame, ...parseHex(scene.background), 1);
    for (const node of scene.nodes) this.drawNode(this.resources, frame, scene, node, frames);
    gl.pass(null, PRESENT_FRAGMENT, { uPicture: frame });
    if (this.listener) (this.resources.probe ??= new FrameProbe(gl, this.listener)).take(frame);
    if (upcoming) this.prepare(sources, upcoming);
  }

  watch(listener: PictureListener | null): void {
    this.listener = listener;
    this.resources?.probe?.dispose();
    if (this.resources) this.resources.probe = null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.watch(null);
    this.disposed = true;
    this.last = null;
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    // The context itself stays usable: a canvas gives the same one to the next compositor.
    this.releaseResources();
  }

  private prepare(sources: SourceTextures, stills: Frames): void {
    const start = performance.now();
    for (const [assetId, { image }] of stills) {
      while (!sources.prepare(assetId, image)) if (performance.now() - start > PREPARE_TIME) return;
    }
  }

  private readonly onLost = (event: Event): void => {
    // Without this the browser never gives the context back.
    event.preventDefault();
    this.resources?.probe?.dispose();
    this.resources = null;
  };

  private readonly onRestored = (): void => {
    this.resources = null;
    // Frames that were closed in the meantime are skipped; the owner's next render brings them back.
    if (this.last) this.render(this.last.scene, this.last.frames);
  };

  private createResources(): Resources {
    const gl = new Gl(this.context);
    return { gl, sources: new SourceTextures(gl), tables: new ColourTables(gl), probe: null };
  }

  private releaseResources(): void {
    if (this.resources && !this.context.isContextLost()) {
      this.resources.sources.dispose();
      this.resources.tables.dispose();
      this.resources.gl.dispose();
    }
    this.resources = null;
  }

  private drawNode(r: Resources, frame: Target, scene: Scene, node: SceneNode, frames: Frames): void {
    if (node.kind === 'layer') {
      this.drawLayer(r, frame, scene, subtitleLayer(node.layer, scene), frames, node.layer.blend);
      return;
    }
    // Both pictures are finished in full-frame targets first, so that moved and turned clips take part as they look.
    const { gl } = r;
    const side = (layer: SceneLayer | null): { target: Target; drawn: boolean } => {
      const target = gl.acquire(frame.width, frame.height, false);
      gl.clear(target, 0, 0, 0, 0);
      return { target, drawn: layer !== null && this.drawLayer(r, target, scene, layer, frames, 'normal') };
    };
    const from = side(node.from);
    const to = side(node.to);
    if (from.drawn || to.drawn) {
      const backdrop = gl.acquire(frame.width, frame.height, false);
      gl.copy(frame, backdrop);
      gl.pass(frame, TRANSITION_FRAGMENT, {
        uFrom: from.target,
        uTo: to.target,
        uBackdrop: backdrop,
        uType: TRANSITION_INDEX[node.type],
        uProgress: Math.min(1, Math.max(0, node.progress)),
        uOutput: [frame.width, frame.height],
        uFromMode: BLEND_INDEX[node.from?.blend ?? 'normal'],
        uToMode: BLEND_INDEX[node.to.blend],
      });
      gl.release(backdrop);
    }
    gl.release(from.target);
    gl.release(to.target);
  }

  /** Returns false when there was nothing to draw. */
  private drawLayer(
    r: Resources, target: Target, scene: Scene, layer: SceneLayer, frames: Frames, blend: SceneLayer['blend'],
  ): boolean {
    const { gl } = r;
    const opacity = Math.min(1, Math.max(0, layer.opacity));
    const place: Placement = { scene, target, layer, effects: activeEffects(layer.effects) };
    // Fetched before the opacity test, so that a clip that fades in is on the graphics card in time.
    let current = this.sourcePicture(r, place, frames);
    if (!current) return false;
    if (opacity <= 0 || !(layer.scale > 0)) {
      releasePicture(gl, current);
      return false;
    }

    // Without effects a plain colour is a white pixel, tinted while it is drawn.
    let tint: [number, number, number] = layer.content.kind === 'color' ? parseHex(layer.content.color) : [1, 1, 1];
    if (place.effects.length > 0) {
      if (layer.content.kind !== 'title') {
        const region = effectRegion(current, place, gl.maxTextureSize);
        if (!region) return false;
        const { tex, rotation } = current;
        if (layer.content.kind === 'color') {
          const plain = gl.acquire(region.width, region.height, true);
          gl.clear(plain, ...tint, 1);
          current = { ...current, ...cropTo(current, region), tex: plain, target: plain };
          tint = [1, 1, 1];
        } else if (rotation !== 0 || !tex.exact || tex.width !== region.width || tex.height !== region.height) {
          current = resample(gl, current, region);
        }
      }
      current = applyEffects(gl, r.tables, current, place.effects, scene.frame);
    }

    drawPicture(gl, target, current, placePicture(current, layer, scene, target), {
      tint: [tint[0] * opacity, tint[1] * opacity, tint[2] * opacity, opacity], blend,
    });
    releasePicture(gl, current);
    return true;
  }

  /** The clip's own picture. Of a title too large for one texture this is only the part that is needed. */
  private sourcePicture({ gl, sources }: Resources, place: Placement, frames: Frames): Picture | null {
    const { scene, target, layer } = place;
    const { content, key } = layer;
    if (content.kind === 'title') {
      const density = Math.max(target.width / scene.width, target.height / scene.height) * titleStep(layer.scale);
      const point = { width: 1, height: 1 };
      const needed = areaFor(point, place);
      if (!needed) return null;
      const size = { width: needed.right - needed.left, height: needed.bottom - needed.top };
      const raster = sources.title(key, content.title, density, size, target);
      if (!raster) return null;
      const box = { width: raster.width / raster.scale, height: raster.height / raster.scale };
      const area = areaFor(box, place);
      const region = area && chooseRegion(box, raster, area, { pixels: Infinity, side: sources.largestTitle(target) });
      return region && sources.titlePicture(key, content.title, region);
    }
    const picture = content.kind === 'media'
      ? sources.frame(key, content.assetId, content.still, frames.get(key))
      : { tex: gl.white, rotation: 0 as const, box: { width: scene.width, height: scene.height } };
    if (!picture) return null;
    const box = fitBox(picture.box, layer.fit, scene);
    return { ...picture, target: null, box, content: box, marginX: 0, marginY: 0, freeStanding: false };
  }
}

/** A layer on its way into a target that shows the whole scene. */
interface Placement {
  scene: Scene;
  target: Target;
  layer: SceneLayer;
  effects: ReturnType<typeof activeEffects>;
}

/** The part of a layer's picture that is needed for what the target shows of it. */
function areaFor(box: Size, { scene, target, layer, effects }: Placement): Area | null {
  const seen = visibleArea(placeBox(box, layer, scene, target), box, target);
  return seen && neededArea(effects, seen, box);
}

/** Titles are redrawn in steps of a fifth, not for every frame of a zoom. Scale 1 is a step, so it is exact. */
function titleStep(scale: number): number {
  if (!(scale > 0)) return 0;
  return 2 ** (Math.ceil(Math.log2(Math.min(64, Math.max(1 / 64, scale))) * 4 - 1e-6) / 4);
}

/**
 * Resolution at which effects work: that of the output for a clip at its normal size. For an enlarged clip it is the
 * file's own where that is enough, else up to that of the clip in steps of two, so that a zoom does not reallocate for
 * every frame. If the picture gets too large at that resolution, only the part that shows is worked on.
 */
function effectRegion({ box, tex, rotation }: Picture, place: Placement, maxTextureSize: number): Region | null {
  const { scene, target, layer } = place;
  const step = 2 ** Math.max(0, Math.ceil(Math.log2(Math.max(1, layer.scale)) - 1e-6));
  const texels = (size: number, stored: number) => {
    const own = stored / size;
    return own >= Math.max(1, layer.scale) && own < step ? stored : size * step;
  };
  const turned = rotation === 90 || rotation === 270;
  const wanted = {
    width: texels((box.width * target.width) / scene.width, turned ? tex.height : tex.width),
    height: texels((box.height * target.height) / scene.height, turned ? tex.width : tex.height),
  };
  const area = areaFor(box, place);
  const output = target.width * target.height;
  return area && chooseRegion(box, wanted, area, {
    pixels: Math.max(output, Math.min(4 * output, MAX_EFFECT_PIXELS)), side: maxTextureSize,
  });
}
