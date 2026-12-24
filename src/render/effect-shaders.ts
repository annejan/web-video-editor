/** Fragment shaders of the video effects. The mathematics is in sRGB values unless it says otherwise. */

const LUMA = 'const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);';

const PICTURE = `
in vec2 vUv;
uniform sampler2D uPicture;
uniform vec2 uBox;     // size of what is in the texture, in project pixels
uniform vec2 uContent; // size of the clip's own picture
uniform vec2 uMargin;  // from the texture's top left corner to that of the content, see Picture
out vec4 outColour;
vec2 contentPosition() { return vUv * uBox - uMargin; }
vec2 contentSize() { return uContent; }
`;

/** An effect that changes each colour `c` (not premultiplied) by itself. */
export const perColour = (declarations: string, body: string): string => `
${PICTURE}
${LUMA}
${declarations}
void main() {
  vec4 s = texelFetch(uPicture, ivec2(gl_FragCoord.xy), 0);
  if (s.a <= 0.0) { outColour = vec4(0.0); return; }
  vec3 c = s.rgb / s.a;
  ${body}
  outColour = vec4(clamp(c, 0.0, 1.0) * s.a, s.a);
}`;

/** Exposure and white balance in linear light, then contrast, saturation and hue as in CSS filters. */
export const COLOR = perColour(`
uniform float exposure, contrast, saturation, temperature, tint, hue;
vec3 toLinear(vec3 v) { return mix(v / 12.92, pow((v + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), v)); }
vec3 toSrgb(vec3 v) { return mix(v * 12.92, 1.055 * pow(v, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), v)); }
`, `
  if (exposure != 0.0 || temperature != 0.0 || tint != 0.0) {
    vec3 gains = exp2(vec3(0.5 * temperature, -0.5 * tint, -0.5 * temperature));
    c = toSrgb(toLinear(c) * exp2(exposure) * gains / dot(gains, LUMA));
  }
  c = (c - 0.5) * contrast + 0.5;
  c = mix(vec3(dot(c, LUMA)), c, saturation);
  if (hue != 0.0) {
    float angle = radians(hue);
    float co = cos(angle);
    float si = sin(angle);
    const vec3 W = vec3(0.213, 0.715, 0.072);
    c = vec3(
      dot(c, W + co * vec3(0.787, -0.715, -0.072) + si * vec3(-0.213, -0.715, 0.928)),
      dot(c, W + co * vec3(-0.213, 0.285, -0.072) + si * vec3(0.143, 0.140, -0.283)),
      dot(c, W + co * vec3(-0.213, -0.715, 0.928) + si * vec3(-0.787, 0.715, 0.072)));
  }`);

/** Lift moves the blacks and leaves white alone, gain scales, gamma bends the middle. Each channel adds its own to the common one. */
export const LIFT_GAMMA_GAIN = perColour(`
uniform float lift, gamma, gain;
uniform float liftRed, liftGreen, liftBlue, gammaRed, gammaGreen, gammaBlue, gainRed, gainGreen, gainBlue;`, `
  vec3 lifts = lift + vec3(liftRed, liftGreen, liftBlue);
  vec3 gains = gain * vec3(gainRed, gainGreen, gainBlue);
  c = pow(clamp((c + lifts * (1.0 - c)) * gains, 0.0, 1.0), 1.0 / (gamma * vec3(gammaRed, gammaGreen, gammaBlue)));`);

export const GRAYSCALE = perColour('uniform float amount;', 'c = mix(c, vec3(dot(c, LUMA)), amount);');

export const SEPIA = perColour('uniform float amount;', `
  c = mix(c, vec3(dot(c, vec3(0.393, 0.769, 0.189)), dot(c, vec3(0.349, 0.686, 0.168)),
    dot(c, vec3(0.272, 0.534, 0.131))), amount);`);

export const INVERT = perColour('uniform float amount;', 'c = mix(c, 1.0 - c, amount);');

/** Unsharp mask with a 3x3 Gaussian, its samples one project pixel apart. */
export const SHARPEN = `${PICTURE}
uniform float amount;
vec4 at(float x, float y) { return textureLod(uPicture, vUv + vec2(x, y) / uBox, 0.0); }
void main() {
  vec4 s = texelFetch(uPicture, ivec2(gl_FragCoord.xy), 0);
  vec4 soft = 0.25 * s
    + 0.125 * (at(-1.0, 0.0) + at(1.0, 0.0) + at(0.0, -1.0) + at(0.0, 1.0))
    + 0.0625 * (at(-1.0, -1.0) + at(1.0, -1.0) + at(-1.0, 1.0) + at(1.0, 1.0));
  outColour = vec4(clamp(s.rgb + amount * (s.rgb - soft.rgb), 0.0, s.a), s.a);
}`;

/**
 * Transparency from the distance to the key colour in the CbCr plane, which leaves brightness out of it. The unit is
 * the key's own distance from grey: a filmed green screen is much duller than pure green, and whatever the key,
 * white, grey and black are at 1. Keys that are almost grey themselves have no such unit and take a fixed one.
 * Spill removal only touches colours within 45 degrees of the key's hue, and pulls them back to that limit: green
 * reflections turn grey while yellow keeps its colour.
 */
export const CHROMA_KEY = `${PICTURE}
${LUMA}
uniform vec3 key;
uniform float similarity, smoothness, spill;
vec3 toYcc(vec3 c) {
  float y = dot(c, LUMA);
  return vec3(y, (c.b - y) / 1.8556, (c.r - y) / 1.5748);
}
vec3 toRgb(vec3 v) {
  float r = v.x + 1.5748 * v.z;
  float b = v.x + 1.8556 * v.y;
  return vec3(r, (v.x - LUMA.r * r - LUMA.b * b) / LUMA.g, b);
}
void main() {
  vec4 s = texelFetch(uPicture, ivec2(gl_FragCoord.xy), 0);
  if (s.a <= 0.0) { outColour = vec4(0.0); return; }
  vec3 ycc = toYcc(s.rgb / s.a);
  vec2 keyChroma = toYcc(key).yz;
  float strength = length(keyChroma);
  float distance = length(ycc.yz - keyChroma) / max(strength, 0.08);
  float kept = smoothstep(similarity, similarity + max(smoothness, 0.001), distance);
  if (strength > 0.01) {
    vec2 axis = keyChroma / strength;
    float along = dot(ycc.yz, axis);
    float across = abs(dot(ycc.yz, vec2(-axis.y, axis.x)));
    ycc.yz -= axis * max(0.0, along - across) * spill;
  }
  float a = s.a * kept;
  outColour = vec4(clamp(toRgb(ycc), 0.0, 1.0) * a, a);
}`;

/** The edges are distances in project pixels from the content's sides. A side of 0 without feather cuts nothing. */
export const CROP = `${PICTURE}
uniform vec4 uInset;  // left, right, top, bottom
uniform float uFeather;
uniform float uTexel; // project pixels per texel
float side(float distance, float inset) {
  if (inset <= 0.0 && uFeather <= 0.0) return 1.0;
  float inside = distance - inset;
  return uFeather > uTexel ? smoothstep(0.0, uFeather, inside) : clamp(inside / uTexel + 0.5, 0.0, 1.0);
}
void main() {
  vec2 p = contentPosition();
  vec2 q = contentSize() - p;
  float kept = side(p.x, uInset.x) * side(q.x, uInset.y) * side(p.y, uInset.z) * side(q.y, uInset.w);
  outColour = texelFetch(uPicture, ivec2(gl_FragCoord.xy), 0) * kept;
}`;

export const MIRROR = `${PICTURE}
uniform vec2 uFlip;
void main() {
  ivec2 last = textureSize(uPicture, 0) - 1;
  ivec2 p = ivec2(gl_FragCoord.xy);
  outColour = texelFetch(uPicture, ivec2(uFlip.x > 0.5 ? last.x - p.x : p.x, uFlip.y > 0.5 ? last.y - p.y : p.y), 0);
}`;

/** An ellipse: 0 in the centre, 1 in the corners. */
export const VIGNETTE = `${PICTURE}
uniform float amount, size, softness;
void main() {
  vec4 s = texelFetch(uPicture, ivec2(gl_FragCoord.xy), 0);
  float distance = length(contentPosition() / contentSize() * 2.0 - 1.0) / sqrt(2.0);
  outColour = vec4(s.rgb * (1.0 - amount * smoothstep(size, size + max(softness, 0.001), distance)), s.a);
}`;

/** First step of pixelate: one texel per block, holding the average of that block. */
export const PIXELATE_GATHER = `${PICTURE}
uniform vec2 uFirstBlock;
uniform float uSize;
uniform vec2 uTexelsPerPixel;
void main() {
  vec2 block = uFirstBlock + floor(gl_FragCoord.xy);
  float texels = uSize * max(uTexelsPerPixel.x, uTexelsPerPixel.y);
  int n = int(clamp(ceil(texels), 1.0, 8.0));
  float level = max(0.0, log2(texels / float(n)));
  vec4 sum = vec4(0.0);
  for (int j = 0; j < n; j++) {
    for (int i = 0; i < n; i++) {
      vec2 p = (block + (vec2(i, j) + 0.5) / float(n)) * uSize;
      sum += textureLod(uPicture, clamp((p + uMargin) / uBox, 0.0, 1.0), level);
    }
  }
  outColour = sum / float(n * n);
}`;

export const PIXELATE_SPREAD = `${PICTURE}
uniform vec2 uFirstBlock;
uniform float uSize;
void main() {
  ivec2 block = ivec2(floor(contentPosition() / uSize) - uFirstBlock);
  outColour = texelFetch(uPicture, clamp(block, ivec2(0), textureSize(uPicture, 0) - 1), 0);
}`;

/**
 * One grain per project pixel, from an integer hash of its place and the frame number, so every machine and every
 * output size gives the same grain. A preview texel that covers several grains shows their average.
 */
export const GRAIN = `${PICTURE}
${LUMA}
uniform float amount;
uniform int uFrame;
uniform vec2 uTexelsPerPixel;
float grain(ivec2 cell) {
  uvec3 v = uvec3(uint(cell.x), uint(cell.y), uint(uFrame)) * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x;
  return (float(v.x >> 8u) + float(v.y >> 8u)) / 16777216.0 - 1.0;
}
void main() {
  vec4 s = texelFetch(uPicture, ivec2(gl_FragCoord.xy), 0);
  if (s.a <= 0.0) { outColour = vec4(0.0); return; }
  vec2 span = 1.0 / uTexelsPerPixel;
  ivec2 n = ivec2(clamp(round(span), 1.0, 8.0));
  vec2 corner = contentPosition() - span * 0.5;
  float sum = 0.0;
  for (int j = 0; j < n.y; j++) {
    for (int i = 0; i < n.x; i++) sum += grain(ivec2(floor(corner + (vec2(i, j) + 0.5) / vec2(n) * span)));
  }
  vec3 c = s.rgb / s.a;
  float luma = dot(c, LUMA);
  c += sum / float(n.x * n.y) * amount * 0.5 * mix(0.4, 1.0, 4.0 * luma * (1.0 - luma));
  outColour = vec4(clamp(c, 0.0, 1.0) * s.a, s.a);
}`;

/** Weights and offsets for pairs of texels; bilinear filtering reads two at once. */
export const BLUR_TAPS = 16;
export const BLUR = `
in vec2 vUv;
uniform sampler2D uPicture;
uniform vec2 uStep;
uniform float uOffsets[${BLUR_TAPS}];
uniform float uWeights[${BLUR_TAPS}];
uniform int uCount;
out vec4 outColour;
void main() {
  vec4 sum = textureLod(uPicture, vUv, 0.0) * uWeights[0];
  for (int i = 1; i < uCount; i++) {
    vec2 d = uStep * uOffsets[i];
    sum += (textureLod(uPicture, vUv + d, 0.0) + textureLod(uPicture, vUv - d, 0.0)) * uWeights[i];
  }
  outColour = sum;
}`;

/** Copies the picture into the middle of a larger one. */
export const PAD = `
uniform sampler2D uPicture;
uniform ivec2 uShift;
out vec4 outColour;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) - uShift;
  ivec2 size = textureSize(uPicture, 0);
  outColour = all(greaterThanEqual(p, ivec2(0))) && all(lessThan(p, size)) ? texelFetch(uPicture, p, 0) : vec4(0.0);
}`;
