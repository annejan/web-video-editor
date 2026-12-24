/** Runs a layer's video effects one after another on its own picture, before the clip is placed in the frame. */
import type { SceneLayer } from '../core/contracts';
import { isStraight } from '../core/curves';
import { effectDef } from '../core/effect-defs';
import { blur, BLUR_REACH } from './blur';
import { CURVES, LUT_1D, LUT_3D } from './colour-shaders';
import * as fx from './effect-shaders';
import { parseHex, type Size } from './geometry';
import type { Gl, UniformValue } from './gl';
import { type Picture, releasePicture } from './picture';
import { type Area, grow } from './region';
import type { ColourTables } from './tables';

type Effect = SceneLayer['effects'][number];
type Values = (key: string) => number;

/** Parameters with these values leave the picture as it is, so the effect is skipped altogether. */
const isNeutral: Record<string, (v: Values, effect: Effect) => boolean> = {
  color: (v) => v('exposure') === 0 && v('contrast') === 1 && v('saturation') === 1 && v('temperature') === 0
    && v('tint') === 0 && v('hue') === 0,
  'lift-gamma-gain': (v) => ['', 'Red', 'Green', 'Blue'].every((channel) =>
    v(`lift${channel}`) === 0 && v(`gamma${channel}`) === 1 && v(`gain${channel}`) === 1),
  curves: (_, { curves }) => Object.values(curves ?? {}).every(isStraight),
  lut: (v, { lut }) => !lut || v('strength') <= 0,
  grayscale: (v) => v('amount') <= 0,
  sepia: (v) => v('amount') <= 0,
  invert: (v) => v('amount') <= 0,
  blur: (v) => v('radius') <= 0,
  sharpen: (v) => v('amount') <= 0,
  'chroma-key': () => false,
  crop: (v) => ['left', 'right', 'top', 'bottom', 'feather'].every((key) => v(key) <= 0),
  mirror: (v) => v('horizontal') < 0.5 && v('vertical') < 0.5,
  vignette: (v) => v('amount') <= 0,
  pixelate: (v) => v('size') <= 1,
  grain: (v) => v('amount') <= 0,
};

/** Effects whose shader takes the parameters under their own names. */
const DIRECT: Record<string, string> = {
  color: fx.COLOR,
  'lift-gamma-gain': fx.LIFT_GAMMA_GAIN,
  grayscale: fx.GRAYSCALE,
  sepia: fx.SEPIA,
  invert: fx.INVERT,
  sharpen: fx.SHARPEN,
  'chroma-key': fx.CHROMA_KEY,
  vignette: fx.VIGNETTE,
  grain: fx.GRAIN,
};

const reader = (effect: Effect): Values => {
  const defaults = effectDef(effect.type)?.params;
  return (key) => effect.params[key] ?? defaults?.find((p) => p.key === key)?.default ?? 0;
};

/** The effects that change something, so that a layer without any can skip the intermediate picture. */
export function activeEffects(effects: readonly Effect[]): Effect[] {
  return effects.filter((e) => {
    const neutral = isNeutral[e.type];
    return neutral !== undefined && !neutral(reader(e), e);
  });
}

/**
 * The part of a picture that the effects need to get the given part of their result right, both in units of the
 * picture's box, whose width is `width` and whose height is `height`.
 */
export function neededArea(effects: readonly Effect[], result: Area, { width, height }: Size): Area {
  return effects.reduceRight((area, effect) => {
    const value = reader(effect);
    switch (effect.type) {
      case 'blur': return grow(area, BLUR_REACH * value('radius'));
      case 'pixelate': return grow(area, value('size'));
      case 'sharpen': return grow(area, 1);
      case 'mirror': {
        const [flipX, flipY] = [value('horizontal') > 0.5, value('vertical') > 0.5];
        return {
          left: flipX ? width - area.right : area.left, right: flipX ? width - area.left : area.right,
          top: flipY ? height - area.bottom : area.top, bottom: flipY ? height - area.top : area.bottom,
        };
      }
      default: return area;
    }
  }, result);
}

/** Needs an upright picture. Returns the result; the given picture is released. */
export function applyEffects(gl: Gl, tables: ColourTables, picture: Picture, effects: readonly Effect[], frame: number): Picture {
  return effects.reduce((current, effect) => applyEffect(gl, tables, current, effect, frame), picture);
}

function applyEffect(gl: Gl, tables: ColourTables, picture: Picture, effect: Effect, frame: number): Picture {
  const value = reader(effect);
  const { tex, box, content, marginX, marginY } = picture;

  switch (effect.type) {
    case 'blur':
      return blur(gl, picture, value('radius'));
    case 'crop':
      return run(gl, picture, fx.CROP, {
        uInset: [
          (value('left') / 100) * content.width, (value('right') / 100) * content.width,
          (value('top') / 100) * content.height, (value('bottom') / 100) * content.height,
        ],
        uFeather: (value('feather') / 100) * Math.min(content.width, content.height),
        uTexel: Math.max(box.width / tex.width, box.height / tex.height),
      });
    case 'mirror': {
      const flip = [value('horizontal'), value('vertical')] as const;
      return {
        ...run(gl, picture, fx.MIRROR, { uFlip: flip }),
        marginX: flip[0] > 0.5 ? box.width - marginX - content.width : marginX,
        marginY: flip[1] > 0.5 ? box.height - marginY - content.height : marginY,
      };
    }
    case 'pixelate':
      return pixelate(gl, picture, value('size'));
    case 'curves':
      return effect.curves ? run(gl, picture, CURVES, tables.curves(effect.curves)) : picture;
    case 'lut': {
      const { lut } = effect;
      if (!lut) return picture;
      return run(gl, picture, lut.dimensions === 3 ? LUT_3D : LUT_1D, {
        ...tables.lut(lut), uDomainMin: lut.domainMin, uDomainMax: lut.domainMax, strength: value('strength'),
      });
    }
    default: {
      const shader = DIRECT[effect.type];
      const def = effectDef(effect.type);
      if (!shader || !def) return picture;
      return run(gl, picture, shader, {
        ...Object.fromEntries(def.params.map((p) => [p.key, value(p.key)])),
        ...Object.fromEntries(def.colors.map((c) => [c.key, parseHex(effect.colors[c.key] ?? c.default)])),
        uFrame: frame,
      });
    }
  }
}

function run(gl: Gl, picture: Picture, shader: string, uniforms: Record<string, UniformValue>): Picture {
  const target = gl.acquire(picture.tex.width, picture.tex.height, true);
  gl.setMipmaps(picture.tex, false);
  gl.pass(target, shader, { ...commonUniforms(picture), ...uniforms });
  releasePicture(gl, picture);
  return { ...picture, tex: target, target };
}

function commonUniforms({ tex, box, content, marginX, marginY }: Picture): Record<string, UniformValue> {
  return {
    uPicture: tex,
    uBox: [box.width, box.height],
    uContent: [content.width, content.height],
    uMargin: [marginX, marginY],
    uTexelsPerPixel: [tex.width / box.width, tex.height / box.height],
  };
}

/** Blocks are counted from the content's top left corner. */
function pixelate(gl: Gl, picture: Picture, size: number): Picture {
  const { tex, box, marginX, marginY } = picture;
  const firstX = Math.floor(-marginX / size);
  const firstY = Math.floor(-marginY / size);
  const blocks = gl.acquire(
    Math.ceil((box.width - marginX) / size) - firstX, Math.ceil((box.height - marginY) / size) - firstY, true,
  );
  const uniforms = { uFirstBlock: [firstX, firstY], uSize: size };
  gl.setMipmaps(tex, (size * Math.max(tex.width / box.width, tex.height / box.height)) > 8);
  gl.pass(blocks, fx.PIXELATE_GATHER, { ...commonUniforms(picture), ...uniforms });
  const result = run(gl, picture, fx.PIXELATE_SPREAD, { ...uniforms, uPicture: blocks });
  gl.release(blocks);
  return result;
}
