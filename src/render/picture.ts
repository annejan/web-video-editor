/** A layer's picture on its way from the source to the frame, and the draw call that places it. */
import type { BlendMode } from '../core/types';
import type { Gl, Target, Tex } from './gl';
import { type Affine, fillTarget, type QuarterTurn, type Size, storedGradients, uprightToStored } from './geometry';
import { BLEND_INDEX, LAYER_BLEND_FRAGMENT, LAYER_FRAGMENT, LAYER_VERTEX } from './shaders';

export interface Picture {
  tex: Tex;
  /** Set when `tex` is a target that goes back to the pool after use. */
  target: Target | null;
  /** Clockwise turn that makes the stored picture upright. */
  rotation: QuarterTurn;
  /** Size in project pixels at scale 1, margin included. */
  box: Size;
  /** Transparent space around the content, in project pixels on each side. */
  marginX: number;
  marginY: number;
  /** The content fades out into the margin instead of ending at a hard edge: a blur may spread beyond the box. */
  freeStanding: boolean;
}

export interface Paint {
  /** Premultiplied colour that the picture is multiplied by. */
  tint: readonly [number, number, number, number];
  blend: BlendMode;
}

const PLAIN: Paint = { tint: [1, 1, 1, 1], blend: 'normal' };

/** Draws the picture over the content of the target. */
export function drawPicture(gl: Gl, target: Target, picture: Picture, m: Affine, paint: Paint = PLAIN): void {
  const gradients = storedGradients(m, picture.rotation);
  const edge = [Math.hypot(m.a, m.b), Math.hypot(m.c, m.d)] as const;
  if (!gradients || edge[0] < 1e-3 || edge[1] < 1e-3) return;
  const { tex } = picture;
  const texels = (g: readonly [number, number]) => Math.hypot(g[0] * tex.width, g[1] * tex.height);
  const footprint = Math.max(texels(gradients.x), texels(gradients.y));
  gl.setMipmaps(tex, footprint > 2.05);
  const uniforms = {
    uPicture: tex,
    uTurn: uprightToStored(picture.rotation),
    uGradX: gradients.x,
    uGradY: gradients.y,
    uSpread: footprint > 1.001 ? Math.min(1, (footprint - 1) * 2) : 0,
    uAxes: [m.a, m.b, m.c, m.d],
    uOrigin: [m.e, m.f],
    uEdge: edge,
    uOutput: [target.width, target.height],
    uTint: paint.tint,
  };
  if (paint.blend === 'normal') {
    gl.draw(target, LAYER_VERTEX, LAYER_FRAGMENT, uniforms, 4, true);
    return;
  }
  const backdrop = gl.acquire(target.width, target.height, target.deep);
  gl.copy(target, backdrop);
  gl.draw(target, LAYER_VERTEX, LAYER_BLEND_FRAGMENT,
    { ...uniforms, uBackdrop: backdrop, uMode: BLEND_INDEX[paint.blend] }, 4, false);
  gl.release(backdrop);
}

/** Hands the picture's target back, if it has one. */
export function releasePicture(gl: Gl, picture: Picture): void {
  if (picture.target) gl.release(picture.target);
}

/** The picture turned upright and drawn at another resolution. The given picture is released. */
export function resample(gl: Gl, picture: Picture, width: number, height: number): Picture {
  const target = gl.acquire(width, height, true);
  gl.clear(target, 0, 0, 0, 0);
  drawPicture(gl, target, picture, fillTarget(target));
  releasePicture(gl, picture);
  return { ...picture, tex: target, target, rotation: 0 };
}
