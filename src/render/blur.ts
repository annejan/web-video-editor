/** Gaussian blur: large radii are done on a reduced picture, so the cost hardly depends on the radius. */
import { BLUR, BLUR_TAPS, PAD } from './effect-shaders';
import type { Gl, Target } from './gl';
import { type Picture, releasePicture, resize } from './picture';

/** Area under the normal distribution between 0 and x standard deviations (Abramowitz and Stegun 7.1.27). */
function normalArea(x: number): number {
  const t = x / Math.SQRT2;
  return 0.5 - 0.5 / (1 + t * (0.278393 + t * (0.230389 + t * (0.000972 + t * 0.078108)))) ** 4;
}

/**
 * Each weight is the Gaussian's area over one texel: with point samples small radii would come out too weak, and
 * weaker in a small preview than in the export. Neighbouring weights are merged into one bilinear sample each;
 * index 0 is the centre.
 */
export function blurKernel(sigma: number): { offsets: number[]; weights: number[]; count: number } {
  const reach = Math.min(2 * (BLUR_TAPS - 1), Math.max(1, Math.ceil(3 * sigma)));
  const centre = 2 * normalArea(0.5 / sigma);
  const weight = (i: number) => (i > reach ? 0 : normalArea((i + 0.5) / sigma) - normalArea((i - 0.5) / sigma));
  const offsets = new Array<number>(BLUR_TAPS).fill(0);
  const weights = new Array<number>(BLUR_TAPS).fill(0);
  weights[0] = centre;
  let total = centre;
  let count = 1;
  for (let i = 1; i <= reach; i += 2) {
    const near = weight(i);
    const far = weight(i + 1);
    const sum = near + far;
    if (sum <= 0) break;
    offsets[count] = i + far / sum;
    weights[count] = sum;
    total += 2 * sum;
    count++;
  }
  return { offsets, weights: weights.map((w) => w / total), count };
}

function pad(gl: Gl, picture: Picture, amount: number): Picture {
  const { tex, box } = picture;
  const x = Math.ceil((amount * tex.width) / box.width);
  const y = Math.ceil((amount * tex.height) / box.height);
  const target = gl.acquire(tex.width + 2 * x, tex.height + 2 * y, true);
  // The target is smaller than asked for when it would exceed the largest texture; keep the picture centred.
  const shiftX = Math.floor((target.width - tex.width) / 2);
  const shiftY = Math.floor((target.height - tex.height) / 2);
  gl.pass(target, PAD, { uPicture: tex, uShift: [shiftX, shiftY] });
  releasePicture(gl, picture);
  const width = (box.width * target.width) / tex.width;
  const height = (box.height * target.height) / tex.height;
  return {
    ...picture, tex: target, target, box: { width, height },
    marginX: picture.marginX + (shiftX * box.width) / tex.width,
    marginY: picture.marginY + (shiftY * box.height) / tex.height,
  };
}

/** Pixels beyond this many radii have no influence on the result: the kernel's reach and that of the reduced copies. */
export const BLUR_REACH = 3.5;

/** `radius` is the standard deviation in project pixels, as in CSS. The given picture is released. */
export function blur(gl: Gl, source: Picture, radius: number): Picture {
  const sigmaIn = (p: Picture) => [
    (radius * p.tex.width) / p.box.width, (radius * p.tex.height) / p.box.height,
  ] as const;
  if (Math.max(...sigmaIn(source)) < 0.15) return source;

  let picture = source.freeStanding ? pad(gl, source, 3 * radius) : source;
  const { width, height } = picture.tex;
  const halvings = Math.max(0, Math.floor(Math.log2(Math.max(...sigmaIn(picture)) / 4)));
  for (let i = 1; i <= halvings; i++) {
    picture = resize(gl, picture, width / 2 ** i, height / 2 ** i);
  }

  const sigmas = sigmaIn(picture);
  // Averaging on the way down and interpolating on the way up blur a little themselves.
  const own = halvings > 0 ? (1 - 4 ** -halvings) / 12 + 1 / 6 : 0;
  for (const axis of [0, 1] as const) {
    const sigma = Math.sqrt(Math.max(0.01, sigmas[axis] ** 2 - own));
    const { offsets, weights, count } = blurKernel(sigma);
    const target: Target = gl.acquire(picture.tex.width, picture.tex.height, true);
    gl.setMipmaps(picture.tex, false);
    gl.pass(target, BLUR, {
      uPicture: picture.tex, uOffsets: offsets, uWeights: weights, uCount: count,
      uStep: axis === 0 ? [1 / target.width, 0] : [0, 1 / target.height],
    });
    releasePicture(gl, picture);
    picture = { ...picture, tex: target, target };
  }
  return halvings > 0 ? resize(gl, picture, width, height) : picture;
}
