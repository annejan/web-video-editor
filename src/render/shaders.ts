/** Shaders that place, blend and combine layers. All colours in and out are premultiplied. */
import type { BlendMode, TransitionType } from '../core/types';

export const BLEND_INDEX: Record<BlendMode, number> = {
  normal: 0, multiply: 1, screen: 2, overlay: 3, add: 4, darken: 5, lighten: 6, difference: 7,
};

export const TRANSITION_INDEX: Record<TransitionType, number> = {
  crossfade: 0, 'dip-to-black': 1, 'wipe-left': 2, 'wipe-right': 3, 'wipe-up': 4, 'wipe-down': 5,
  'slide-left': 6, 'slide-right': 7, circle: 8, zoom: 9,
};

/** B(cb, cs) of the W3C compositing specification, on colours that are not premultiplied. */
const BLEND = `
vec3 blendColours(int mode, vec3 cb, vec3 cs) {
  switch (mode) {
    case 1: return cb * cs;
    case 2: return cb + cs - cb * cs;
    case 3: return mix(2.0 * cb * cs, 1.0 - 2.0 * (1.0 - cb) * (1.0 - cs), step(vec3(0.5), cb));
    case 4: return min(vec3(1.0), cb + cs);
    case 5: return min(cb, cs);
    case 6: return max(cb, cs);
    case 7: return abs(cb - cs);
    default: return cs;
  }
}

// The source's share of the result: (1 - ab) cs + ab B(cb, cs), times the source's alpha.
vec3 blendShare(int mode, vec4 backdrop, vec4 source) {
  if (mode == 0 || source.a <= 0.0 || backdrop.a <= 0.0) return source.rgb;
  vec3 cb = min(backdrop.rgb / backdrop.a, 1.0);
  vec3 cs = min(source.rgb / source.a, 1.0);
  return mix(source.rgb, source.a * blendColours(mode, cb, cs), backdrop.a);
}
`;

/** A picture's unit square, one output pixel larger on every side to leave room for the smoothed edge. */
export const LAYER_VERTEX = `
uniform vec4 uAxes;   // the affine matrix's a, b, c, d
uniform vec2 uOrigin; // its e, f
uniform vec2 uEdge;   // the lengths of the box's sides in output pixels
uniform vec2 uOutput;
out vec2 vUv;
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vUv = corner + (corner * 2.0 - 1.0) / uEdge;
  vec2 pixel = uAxes.xy * vUv.x + uAxes.zw * vUv.y + uOrigin;
  gl_Position = vec4(pixel / uOutput * 2.0 - 1.0, 0.0, 1.0);
}`;

/**
 * Averages four samples spread over the area that one output pixel covers, each with half the footprint. That is
 * sharper than plain trilinear filtering and does not shimmer. uSpread is 0 when the picture is not made smaller,
 * so a 1:1 picture passes through unchanged.
 */
const LAYER_BODY = `
in vec2 vUv;
uniform sampler2D uPicture;
uniform mat2 uTurn;
uniform vec2 uGradX;
uniform vec2 uGradY;
uniform float uSpread;
uniform vec2 uEdge;
uniform vec4 uTint;
out vec4 outColour;

vec4 layerColour() {
  vec2 uv = uTurn * (vUv - 0.5) + 0.5;
  vec4 colour;
  if (uSpread <= 0.0) {
    colour = textureLod(uPicture, uv, 0.0);
  } else {
    vec2 dx = uGradX * 0.25 * uSpread;
    vec2 dy = uGradY * 0.25 * uSpread;
    vec2 gx = uGradX * 0.5;
    vec2 gy = uGradY * 0.5;
    colour = 0.25 * (textureGrad(uPicture, uv - dx - dy, gx, gy) + textureGrad(uPicture, uv + dx - dy, gx, gy)
      + textureGrad(uPicture, uv - dx + dy, gx, gy) + textureGrad(uPicture, uv + dx + dy, gx, gy));
  }
  vec2 cover = max(clamp(vUv * uEdge + 0.5, 0.0, 1.0) + clamp((1.0 - vUv) * uEdge + 0.5, 0.0, 1.0) - 1.0, 0.0);
  return colour * uTint * (cover.x * cover.y);
}
`;

export const LAYER_FRAGMENT = `${LAYER_BODY}
void main() { outColour = layerColour(); }`;

export const LAYER_BLEND_FRAGMENT = `${LAYER_BODY}${BLEND}
uniform sampler2D uBackdrop;
uniform int uMode;
void main() {
  vec4 source = layerColour();
  vec4 backdrop = texelFetch(uBackdrop, ivec2(gl_FragCoord.xy), 0);
  outColour = vec4(backdrop.rgb * (1.0 - source.a) + blendShare(uMode, backdrop, source),
    backdrop.a + source.a * (1.0 - backdrop.a));
}`;

/**
 * Splits a transition into the outgoing and the incoming picture's contribution, whose sum is the picture. Keeping
 * them apart lets each blend with the backdrop in its own mode; the result is what one would get by finishing the
 * frame once with either clip and running the transition between the two.
 */
export const TRANSITION_FRAGMENT = `${BLEND}
in vec2 vUv;
uniform sampler2D uFrom;
uniform sampler2D uTo;
uniform sampler2D uBackdrop;
uniform int uType;
uniform float uProgress;
uniform vec2 uOutput;
uniform int uFromMode;
uniform int uToMode;
out vec4 outColour;

vec4 inside(sampler2D picture, vec2 uv) {
  vec2 cover = clamp(uv * uOutput + 0.5, 0.0, 1.0) * clamp((1.0 - uv) * uOutput + 0.5, 0.0, 1.0);
  return textureLod(picture, uv, 0.0) * (cover.x * cover.y);
}

void contributions(out vec4 from, out vec4 to) {
  float p = uProgress;
  if (uType == 6 || uType == 7) {
    float side = uType == 6 ? 1.0 : -1.0;
    from = inside(uFrom, vUv + vec2(side * p, 0.0));
    to = inside(uTo, vUv - vec2(side * (1.0 - p), 0.0));
    return;
  }
  if (uType == 9) {
    from = inside(uFrom, (vUv - 0.5) / (1.0 + 0.5 * p) + 0.5) * (1.0 - p);
    to = inside(uTo, (vUv - 0.5) / (1.5 - 0.5 * p) + 0.5) * p;
    return;
  }
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  from = texelFetch(uFrom, pixel, 0);
  to = texelFetch(uTo, pixel, 0);
  if (uType == 1) {
    from *= vec4(vec3(max(0.0, 1.0 - 2.0 * p)), 1.0 - p);
    to *= vec4(vec3(max(0.0, 2.0 * p - 1.0)), p);
    return;
  }
  float shown = p;
  if (uType == 2) shown = clamp((vUv.x - (1.0 - p)) * uOutput.x + 0.5, 0.0, 1.0);
  else if (uType == 3) shown = clamp((p - vUv.x) * uOutput.x + 0.5, 0.0, 1.0);
  else if (uType == 4) shown = clamp((vUv.y - (1.0 - p)) * uOutput.y + 0.5, 0.0, 1.0);
  else if (uType == 5) shown = clamp((p - vUv.y) * uOutput.y + 0.5, 0.0, 1.0);
  else if (uType == 8) {
    float corner = length(uOutput) * 0.5;
    shown = clamp(p * (corner + 1.0) - length((vUv - 0.5) * uOutput), 0.0, 1.0);
  }
  from *= 1.0 - shown;
  to *= shown;
}

void main() {
  vec4 from;
  vec4 to;
  contributions(from, to);
  vec4 backdrop = texelFetch(uBackdrop, ivec2(gl_FragCoord.xy), 0);
  float rest = max(0.0, 1.0 - from.a - to.a);
  outColour = vec4(
    backdrop.rgb * rest + blendShare(uFromMode, backdrop, from) + blendShare(uToMode, backdrop, to),
    backdrop.a * rest + from.a + to.a);
}`;

/** The canvas counts rows from the bottom, targets from the top. */
export const PRESENT_FRAGMENT = `
in vec2 vUv;
uniform sampler2D uPicture;
out vec4 outColour;
void main() { outColour = vec4(textureLod(uPicture, vec2(vUv.x, 1.0 - vUv.y), 0.0).rgb, 1.0); }`;
