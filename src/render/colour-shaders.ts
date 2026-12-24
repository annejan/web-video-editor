/** Fragment shaders of the effects that look colours up in a table. */
import { perColour } from './effect-shaders';

/** Entries in a row of the texture that holds a one-dimensional table. */
export const TABLE_WIDTH = 1024;

/** Reads each channel from its own column of a list of colours. Linear between two entries. */
const LIST = `
uniform sampler2D uTable;
uniform int uSize;
vec3 entry(int i) { return texelFetch(uTable, ivec2(i % ${TABLE_WIDTH}, i / ${TABLE_WIDTH}), 0).rgb; }
vec3 lookUp(vec3 at) {
  vec3 p = clamp(at, 0.0, 1.0) * float(uSize - 1);
  ivec3 i = ivec3(min(floor(p), float(uSize - 2)));
  return mix(vec3(entry(i.r).r, entry(i.g).g, entry(i.b).b),
    vec3(entry(i.r + 1).r, entry(i.g + 1).g, entry(i.b + 1).b), p - vec3(i));
}`;

/**
 * Tetrahedral interpolation: the way from the corner next to black to the opposite one, along the axis with the largest
 * share first and the one with the smallest last. Greys lie on that way, so they stay as neutral as the table has them.
 */
const CUBE = `
uniform sampler3D uTable;
uniform int uSize;
vec3 entry(ivec3 i) { return texelFetch(uTable, i, 0).rgb; }
vec3 lookUp(vec3 at) {
  vec3 p = clamp(at, 0.0, 1.0) * float(uSize - 1);
  ivec3 i = ivec3(min(floor(p), float(uSize - 2)));
  vec3 f = p - vec3(i);
  ivec3 first = f.r >= f.g && f.r >= f.b ? ivec3(1, 0, 0) : f.g >= f.b ? ivec3(0, 1, 0) : ivec3(0, 0, 1);
  ivec3 last = first.b == 0 && f.b <= f.r && f.b <= f.g ? ivec3(0, 0, 1)
    : first.g == 0 && f.g <= f.r ? ivec3(0, 1, 0) : ivec3(1, 0, 0);
  float high = dot(f, vec3(first));
  float low = dot(f, vec3(last));
  float middle = dot(f, vec3(1 - first - last));
  return entry(i) * (1.0 - high) + entry(i + first) * (high - middle)
    + entry(i + 1 - last) * (middle - low) + entry(i + 1) * low;
}`;

export const CURVES = perColour(LIST, 'c = lookUp(c);');

const inDomain = (table: string): string => perColour(`${table}
uniform vec3 uDomainMin, uDomainMax;
uniform float strength;`, 'c = mix(c, lookUp((c - uDomainMin) / (uDomainMax - uDomainMin)), strength);');

export const LUT_1D = inDomain(LIST);
export const LUT_3D = inDomain(CUBE);
