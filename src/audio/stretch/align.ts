/** The first search looks at every fourth sample. */
const COARSE = 4;
/** How much likeness a frame at the edge of the range must have on top to be preferred over one in the middle. */
const PULL = 0.2;
/** Likeness of one period to the next. */
const PERIODIC = 0.9;

/** Sound in one resolution, with running sums of its energy. */
interface Scale {
  channels: readonly Float32Array[];
  energy: Float64Array;
}

function scaleOf(channels: readonly Float32Array[]): Scale {
  const energy = new Float64Array(channels[0]!.length + 1);
  for (let i = 0; i < energy.length - 1; i++) {
    let here = 0;
    for (const data of channels) here += data[i]! ** 2;
    energy[i + 1] = energy[i]! + here;
  }
  return { channels, energy };
}

/** Finds where in the source a frame joins on best to the one before it, by comparing waveforms. */
export class Aligner {
  private readonly full: Scale;
  private readonly small: Scale;
  /** How alike the two places were that the last align() found, 1 at most. */
  likeness = 0;

  /** `half`: samples on both sides of the middle that are compared. */
  constructor(channels: readonly Float32Array[], private readonly half: number) {
    this.full = scaleOf(channels);
    this.small = scaleOf(channels.map((data) => {
      const out = new Float32Array(Math.floor(data.length / COARSE));
      for (let i = 0, o = 0; i < out.length; i++, o += COARSE) {
        out[i] = (data[o]! + data[o + 1]! + data[o + 2]! + data[o + 3]!) / COARSE;
      }
      return out;
    }));
  }

  /**
   * The position within `range` of `target` whose surroundings are most like those of `model`. All are indices in the
   * data, which must go on for `half` + `range` on both sides.
   */
  align(model: number, target: number, range: number): number {
    const coarseModel = Math.round(model / COARSE);
    const rough = this.search(
      this.small, coarseModel, Math.round(target / COARSE), Math.floor(range / COARSE), this.half / COARSE, 1,
      target / COARSE, range / COARSE,
    );
    // Rounding moved the model as well.
    const start = rough * COARSE + model - coarseModel * COARSE;
    const best = this.search(this.full, model, start, COARSE, this.half, 2, target, range);
    return Math.min(target + range, Math.max(target - range, best));
  }

  /** Whether the sound looks the same again within twice `range` samples after `model`. */
  isPeriodic(model: number, range: number): boolean {
    // Any sound is like itself when it is moved by next to nothing.
    this.align(model, model + Math.round(1.2 * range), range);
    return this.likeness > PERIODIC;
  }

  /** `step`: compares every so many samples. */
  private search(
    { channels, energy }: Scale, model: number, centre: number, range: number, half: number, step: number,
    target: number, bound: number,
  ): number {
    const energyAt = (at: number) => Math.max(0, energy[at + half]! - energy[at - half]!) / step + 1e-9;
    const modelEnergy = energyAt(model);
    const first = centre - range;
    const likeness = new Float64Array(2 * range + 1);
    let best = 0;
    let bestScore = -Infinity;
    for (let index = 0; index < likeness.length; index++) {
      const at = first + index;
      let product = 0;
      const shift = at - model;
      for (const data of channels) {
        for (let i = model - half; i < model + half; i += step) product += data[i]! * data[i + shift]!;
      }
      likeness[index] = product / Math.sqrt(modelEnergy * energyAt(at));
      const score = likeness[index]! - PULL * ((at - target) / bound) ** 2;
      if (score > bestScore) {
        bestScore = score;
        best = index;
      }
    }
    // The pull towards the middle has only to choose between periods. If it moved a frame off the best fit as well, by
    // the same bit every time, the sound would be out of tune.
    while (best > 0 && likeness[best - 1]! > likeness[best]!) best--;
    while (best < 2 * range && likeness[best + 1]! > likeness[best]!) best++;
    this.likeness = likeness[best]!;
    return first + best;
  }
}
