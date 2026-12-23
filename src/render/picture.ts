/** A layer's picture on its way from the source to the frame, and the draw call that places it. */
import type { BlendMode } from '../core/types';
import type { Gl, Target, Tex } from './gl';
import { type Affine, placeBox, type QuarterTurn, type Size, storedGradients, uprightToStored } from './geometry';
import type { Region } from './region';
import { BLEND_INDEX, LAYER_BLEND_FRAGMENT, LAYER_FRAGMENT, LAYER_VERTEX } from './shaders';

export interface Picture {
  tex: Tex;
  /** Set when `tex` is a target that goes back to the pool after use. */
  target: Target | null;
  /** Clockwise turn that makes the stored picture upright. */
  rotation: QuarterTurn;
  /** Size of what is in the texture, in project pixels at scale 1. */
  box: Size;
  /** Size of the clip's own picture, without margins and with the parts that are not in the texture. */
  content: Size;
  /**
   * From the box's left and top side to the content's: transparent space, such as room for a shadow. Negative when
   * the texture holds only a part that begins further inside.
   */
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

/** placeBox() for a picture whose content is not in the middle of its box: the content's centre is what is placed. */
export function placePicture(
  { box, content, marginX, marginY }: Frame, placement: Parameters<typeof placeBox>[1], frame: Size, output: Size,
): Affine {
  const m = placeBox(box, placement, frame, output);
  const u = 0.5 - (marginX + content.width / 2) / box.width;
  const v = 0.5 - (marginY + content.height / 2) / box.height;
  return { ...m, e: m.e + m.a * u + m.c * v, f: m.f + m.b * u + m.d * v };
}

/** Hands the picture's target back, if it has one. */
export function releasePicture(gl: Gl, picture: Picture): void {
  if (picture.target) gl.release(picture.target);
}

type Frame = Pick<Picture, 'box' | 'content' | 'marginX' | 'marginY'>;

/** What becomes of a picture's box and margins when only a region of it is in the texture. */
export function cropTo({ box, content, marginX, marginY }: Frame, r: Region): Frame {
  const x = box.width / r.full.width;
  const y = box.height / r.full.height;
  return { box: { width: r.width * x, height: r.height * y }, content, marginX: marginX - r.x * x, marginY: marginY - r.y * y };
}

/** Maps the unit square of the whole picture to a target that holds the region. */
export const fillRegion = ({ full, x, y }: Region): Affine => ({ a: full.width, b: 0, c: 0, d: full.height, e: -x, f: -y });

/** A region of the picture, turned upright and drawn at the region's resolution. The given picture is released. */
export function resample(gl: Gl, picture: Picture, region: Region): Picture {
  const target = gl.acquire(region.width, region.height, true);
  gl.clear(target, 0, 0, 0, 0);
  drawPicture(gl, target, picture, fillRegion(region));
  releasePicture(gl, picture);
  return { ...picture, ...cropTo(picture, region), tex: target, target, rotation: 0 };
}

/** The whole picture, turned upright and drawn at another resolution. The given picture is released. */
export function resize(gl: Gl, picture: Picture, width: number, height: number): Picture {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  return resample(gl, picture, { full: { width: w, height: h }, x: 0, y: 0, width: w, height: h });
}
