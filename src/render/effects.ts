/** Runs a layer's video effects one after another on its own picture, before the clip is placed in the frame. */
import type { SceneLayer } from '../core/contracts';
import { effectDef } from '../core/effect-defs';
import { blur } from './blur';
import * as fx from './effect-shaders';
import { parseHex } from './geometry';
import type { Gl, UniformValue } from './gl';
import { type Picture, releasePicture } from './picture';

type Effect = SceneLayer['effects'][number];
type Values = (key: string) => number;

/** Parameters with these values leave the picture as it is, so the effect is skipped altogether. */
const isNeutral: Record<string, (v: Values) => boolean> = {
  color: (v) => v('exposure') === 0 && v('contrast') === 1 && v('saturation') === 1 && v('temperature') === 0
    && v('tint') === 0 && v('hue') === 0,
  'lift-gamma-gain': (v) => v('lift') === 0 && v('gamma') === 1 && v('gain') === 1,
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
    return neutral !== undefined && !neutral(reader(e));
  });
}

/** Needs an upright picture. Returns the result; the given picture is released. */
export function applyEffects(gl: Gl, picture: Picture, effects: readonly Effect[], frame: number): Picture {
  return effects.reduce((current, effect) => applyEffect(gl, current, effect, frame), picture);
}

function applyEffect(gl: Gl, picture: Picture, effect: Effect, frame: number): Picture {
  const value = reader(effect);
  const { tex, box, marginX, marginY } = picture;
  const content = { width: box.width - 2 * marginX, height: box.height - 2 * marginY };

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
    case 'mirror':
      return run(gl, picture, fx.MIRROR, { uFlip: [value('horizontal'), value('vertical')] });
    case 'pixelate':
      return pixelate(gl, picture, value('size'), content);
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

function commonUniforms({ tex, box, marginX, marginY }: Picture): Record<string, UniformValue> {
  return {
    uPicture: tex,
    uBox: [box.width, box.height],
    uMargin: [marginX, marginY],
    uTexelsPerPixel: [tex.width / box.width, tex.height / box.height],
  };
}

/** Blocks are counted from the content's top left corner. */
function pixelate(gl: Gl, picture: Picture, size: number, content: { width: number; height: number }): Picture {
  const { tex, box, marginX, marginY } = picture;
  const firstX = Math.floor(-marginX / size);
  const firstY = Math.floor(-marginY / size);
  const blocks = gl.acquire(
    Math.ceil((content.width + marginX) / size) - firstX, Math.ceil((content.height + marginY) / size) - firstY, true,
  );
  const uniforms = { uFirstBlock: [firstX, firstY], uSize: size };
  gl.setMipmaps(tex, (size * Math.max(tex.width / box.width, tex.height / box.height)) > 8);
  gl.pass(blocks, fx.PIXELATE_GATHER, { ...commonUniforms(picture), ...uniforms });
  const result = run(gl, picture, fx.PIXELATE_SPREAD, { ...uniforms, uPicture: blocks });
  gl.release(blocks);
  return result;
}
