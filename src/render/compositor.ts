/** Draws a scene: every layer's picture through its effects into the frame, bottom to top. */
import type { Compositor, DecodedFrame, Scene, SceneLayer, SceneNode } from '../core/contracts';
import { activeEffects, applyEffects } from './effects';
import { fitBox, parseHex, placeBox, type Size } from './geometry';
import { Gl, type Target } from './gl';
import { drawPicture, type Picture, releasePicture, resample } from './picture';
import { BLEND_INDEX, PRESENT_FRAGMENT, TRANSITION_FRAGMENT, TRANSITION_INDEX } from './shaders';
import { SourceTextures } from './sources';

type Frames = ReadonlyMap<string, DecodedFrame>;

/** Largest intermediate picture, in pixels. Only strongly enlarged clips with effects get there. */
const MAX_EFFECT_PIXELS = 4096 * 4096;

/** Everything that lives in the graphics context and has to be made again after it was lost. */
interface Resources {
  gl: Gl;
  sources: SourceTextures;
}

export function createCompositor(canvas: HTMLCanvasElement | OffscreenCanvas): Compositor {
  return new WebGLCompositor(canvas);
}

class WebGLCompositor implements Compositor {
  private readonly context: WebGL2RenderingContext;
  private resources: Resources | null = null;
  private last: { scene: Scene; frames: Frames } | null = null;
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

  render(scene: Scene, frames: Frames): void {
    if (this.disposed) return;
    this.last = { scene, frames };
    if (this.context.isContextLost()) return;
    this.resources ??= this.createResources();
    const { gl, sources } = this.resources;
    gl.beginRender();
    sources.collect();

    const frame = gl.acquire(this.canvas.width, this.canvas.height, false);
    gl.clear(frame, ...parseHex(scene.background), 1);
    for (const node of scene.nodes) this.drawNode(this.resources, frame, scene, node, frames);
    gl.pass(null, PRESENT_FRAGMENT, { uPicture: frame });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.last = null;
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    // The context itself stays usable: a canvas gives the same one to the next compositor.
    this.releaseResources();
  }

  private readonly onLost = (event: Event): void => {
    // Without this the browser never gives the context back.
    event.preventDefault();
    this.resources = null;
  };

  private readonly onRestored = (): void => {
    this.resources = null;
    // Frames that were closed in the meantime are skipped; the owner's next render brings them back.
    if (this.last) this.render(this.last.scene, this.last.frames);
  };

  private createResources(): Resources {
    const gl = new Gl(this.context);
    return { gl, sources: new SourceTextures(gl) };
  }

  private releaseResources(): void {
    if (this.resources && !this.context.isContextLost()) {
      this.resources.sources.dispose();
      this.resources.gl.dispose();
    }
    this.resources = null;
  }

  private drawNode(r: Resources, frame: Target, scene: Scene, node: SceneNode, frames: Frames): void {
    if (node.kind === 'layer') {
      this.drawLayer(r, frame, scene, node.layer, frames, node.layer.blend);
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
    const opacity = Math.min(1, Math.max(0, layer.opacity));
    const { gl } = r;
    // Fetched before the opacity test, so that a clip that fades in is on the graphics card in time.
    const picture = this.sourcePicture(r, target, scene, layer, frames);
    if (!picture || opacity <= 0 || !(layer.scale > 0)) return false;

    const natural = { width: picture.box.width, height: picture.box.height };
    const box = layer.content.kind === 'title' ? natural : fitBox(natural, layer.fit, scene);
    let current: Picture = { ...picture, box };

    // Without effects a plain colour is a white pixel, tinted while it is drawn.
    let tint: [number, number, number] = layer.content.kind === 'color' ? parseHex(layer.content.color) : [1, 1, 1];
    const effects = activeEffects(layer.effects);
    if (effects.length > 0) {
      if (layer.content.kind !== 'title') {
        const { width, height } = effectSize(box, layer.scale, scene, target, gl.maxTextureSize);
        if (layer.content.kind === 'color') {
          const plain = gl.acquire(width, height, true);
          gl.clear(plain, ...tint, 1);
          current = { ...current, tex: plain, target: plain };
          tint = [1, 1, 1];
        } else {
          const { tex, rotation } = current;
          if (rotation !== 0 || tex.width !== width || tex.height !== height) current = resample(gl, current, width, height);
        }
      }
      current = applyEffects(gl, current, effects, scene.frame);
    }

    drawPicture(gl, target, current, placeBox(current.box, layer, scene, target), {
      tint: [tint[0] * opacity, tint[1] * opacity, tint[2] * opacity, opacity], blend,
    });
    releasePicture(gl, current);
    return true;
  }

  private sourcePicture(r: Resources, target: Target, scene: Scene, layer: SceneLayer, frames: Frames): Picture | null {
    const { content } = layer;
    if (content.kind === 'media') return r.sources.frame(layer.key, content.assetId, frames.get(layer.key));
    if (content.kind === 'title') {
      const density = Math.max(target.width / scene.width, target.height / scene.height);
      return r.sources.title(layer.key, content.title, density * titleStep(layer.scale), target);
    }
    return {
      tex: r.gl.white, target: null, rotation: 0, box: { width: scene.width, height: scene.height },
      marginX: 0, marginY: 0, freeStanding: false,
    };
  }
}

/** Titles are redrawn in steps of a fifth, not for every frame of a zoom. Scale 1 is a step, so it is exact. */
function titleStep(scale: number): number {
  if (!(scale > 0)) return 0;
  return 2 ** (Math.ceil(Math.log2(Math.min(64, Math.max(1 / 64, scale))) * 4 - 1e-6) / 4);
}

/**
 * Resolution at which effects work: that of the output for a clip at its normal size, and up to that of the enlarged
 * clip in steps of two, so that a zoom does not reallocate for every frame.
 */
function effectSize(box: Size, scale: number, frame: Size, output: Size, maxTextureSize: number): Size {
  const step = 2 ** Math.max(0, Math.ceil(Math.log2(Math.max(1, scale)) - 1e-6));
  const width = box.width * (output.width / frame.width);
  const height = box.height * (output.height / frame.height);
  const roomy = Math.max(output.width * output.height, Math.min(4 * output.width * output.height, MAX_EFFECT_PIXELS));
  const factor = Math.min(step, Math.sqrt(roomy / (width * height)), maxTextureSize / width, maxTextureSize / height);
  return { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) };
}
