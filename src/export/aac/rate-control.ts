import { COARSEST, FINEST } from './allocation';
import { FRAME, MAX_CHANNEL_BITS } from './tables';

const MOST_TRIES = 10;
/** How far the bits of a packet may stay below what it could have, before it is worth another try. */
const PRECISION = 0.03;
/** When bits would go to waste, a packet takes at most this much more than those. */
const GENEROSITY = 0.5;
/** The part of the reservoir that may go to making noise lower than what is heard. */
const FOR_INAUDIBLE = 0.85;
/** The reservoir is kept about this full: room for a sudden sound, and room to save. */
const COMFORTABLE = 0.6;
const RESERVOIR_PULL = 4;
const LEARNING = 0.12;

interface Trial {
  coarseness: number;
  bits: number;
}

/**
 * Keeps the coarseness of the quantiser as even as it can, because that is what gives an even quality, and lets the
 * size of the packets vary within the bit reservoir: what a decoder's input buffer holds. The sum of the packets
 * never exceeds the bitrate by more than the reservoir.
 */
export class RateControl {
  /** Bits saved up, from 0 to `capacity`. */
  private reservoir: number;
  private readonly capacity: number;
  private readonly mean: number;
  private readonly largest: number;
  private usual = 0;

  constructor(bitrate: number, sampleRate: number, channels: number) {
    this.largest = MAX_CHANNEL_BITS * channels;
    this.mean = Math.min((bitrate * FRAME) / sampleRate, this.largest);
    this.capacity = this.largest - this.mean;
    this.reservoir = COMFORTABLE * this.capacity;
  }

  /**
   * Finds the coarseness for a packet. `plan` prepares the packet for one and returns its bits; the last call is the
   * one that counts.
   */
  fit(plan: (coarseness: number) => number): void {
    const most = Math.min(this.largest, Math.floor(this.mean + this.reservoir)) - 7;
    // Fewer than this would make the reservoir overflow: bits that nobody gets.
    const least = Math.max(0, this.mean + this.reservoir - this.capacity);
    const fullness = this.capacity > 0 ? this.reservoir / this.capacity : COMFORTABLE;
    let trial = this.trial(plan, clamp(this.usual + RESERVOIR_PULL * (COMFORTABLE - fullness), FINEST, COARSEST));
    if (trial.bits < least) trial = this.search(plan, trial, least, Math.min(most, least * (1 + GENEROSITY)), COARSEST);
    const spare = Math.min(most, this.mean + this.reservoir * FOR_INAUDIBLE);
    if (trial.bits > spare && trial.coarseness < 0) trial = this.search(plan, trial, spare * (1 - PRECISION), spare, 0);
    if (trial.bits > most) trial = this.search(plan, trial, most * (1 - PRECISION), most, COARSEST);
    this.reservoir = Math.min(this.capacity, this.reservoir + this.mean - ((trial.bits + 7) & ~7));
    // Silence says nothing about the sound that comes after it.
    if (trial.coarseness > FINEST + 1) this.usual += LEARNING * (trial.coarseness - this.usual);
  }

  private trial(plan: (coarseness: number) => number, coarseness: number): Trial {
    return { coarseness, bits: plan(coarseness) };
  }

  /** Looks for a packet of `low` to `high` bits; comes as near as it can, from below, without going beyond `coarsest`. */
  private search(plan: (coarseness: number) => number, first: Trial, low: number, high: number, coarsest: number): Trial {
    const goal = (low + high) / 2;
    let tooFine = FINEST;
    let tooCoarse = coarsest;
    let slope = Math.max(40, first.bits / 8);
    let trial = first;
    for (let i = 0; i < MOST_TRIES && (trial.bits > high || (trial.bits < low && trial.coarseness > FINEST)); i++) {
      if (trial.bits > high) tooFine = trial.coarseness;
      else tooCoarse = trial.coarseness;
      if (tooCoarse - tooFine < 0.05) break;
      let next = Math.max(FINEST, trial.coarseness + (trial.bits - goal) / slope);
      if (next >= tooCoarse || (next <= tooFine && tooFine > FINEST)) next = (tooFine + tooCoarse) / 2;
      const last = trial;
      trial = this.trial(plan, next);
      const measured = (last.bits - trial.bits) / (trial.coarseness - last.coarseness);
      if (measured > 1) slope = measured;
    }
    return trial.bits > high ? this.trial(plan, tooCoarse) : trial;
  }
}

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));
