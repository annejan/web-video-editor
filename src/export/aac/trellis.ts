import { scaleFactorBook } from './codebooks';
import { MAX_BANDS } from './layout';
import { type Quantiser, SCALE_FACTORS } from './quantiser';
import { SILENT } from './sections';
import { MAX_SCALE_FACTOR_STEP } from './tables';

/** How far a scale factor may move from the one that gives a band exactly the noise it may have. */
const FINER = 4;
const COARSER = 3;
const CHOICES = FINER + COARSER + 1;
/** Bits that a line with content is worth when the noise around it doubles its share. */
const WORTH = 1;

/**
 * Scale factors are sent as differences, so a jagged row of them costs bits that the spectrum could use. Finds the row
 * with the lowest sum of bits and noise, near the scale factors that would give each band the noise it may have.
 */
export class ScaleFactorTrellis {
  private readonly cost = [new Float64Array(CHOICES), new Float64Array(CHOICES)] as const;
  private readonly from = new Uint8Array(MAX_BANDS * CHOICES);
  private readonly first = new Int32Array(MAX_BANDS);
  private readonly coded = new Int32Array(MAX_BANDS);

  improve(quantiser: Quantiser, scaleFactors: Int32Array, noise: Float64Array): void {
    const { cost, from, first, coded } = this;
    const { bandCount } = quantiser.layout;
    const steps = scaleFactorBook.bits;
    let count = 0;
    let before = cost[0];
    let now = cost[1];
    for (let b = 0; b < bandCount; b++) {
      if (scaleFactors[b] === SILENT) continue;
      const lowest = Math.max(quantiser.lowest[b]!, scaleFactors[b]! - FINER);
      const highest = Math.min(SCALE_FACTORS - 1, scaleFactors[b]! + COARSER);
      const worth = (WORTH * quantiser.active[b]!) / noise[b]!;
      for (let i = 0; i < CHOICES; i++) {
        now[i] = Infinity;
        const s = lowest + i;
        if (s > highest) continue;
        const slot = quantiser.look(b, s);
        const own = quantiser.fewest[slot]! + worth * quantiser.noise[slot]!;
        if (count === 0) {
          now[i] = own;
          continue;
        }
        const last = first[coded[count - 1]!]!;
        let best = Infinity;
        for (let j = 0; j < CHOICES; j++) {
          const step = s - last - j + MAX_SCALE_FACTOR_STEP;
          if (step < 0 || step > 2 * MAX_SCALE_FACTOR_STEP) continue;
          const total = before[j]! + steps[step]!;
          if (total < best) {
            best = total;
            from[b * CHOICES + i] = j;
          }
        }
        now[i] = best + own;
      }
      first[b] = lowest;
      coded[count++] = b;
      [before, now] = [now, before];
    }
    if (count === 0) return;
    let i = 0;
    for (let k = 1; k < CHOICES; k++) if (before[k]! < before[i]!) i = k;
    // No way through: the steps are too large for this narrow choice.
    if (before[i] === Infinity) return;
    for (let k = count - 1; k >= 0; k--) {
      const b = coded[k]!;
      scaleFactors[b] = first[b]! + i;
      i = from[b * CHOICES + i]!;
    }
  }
}
