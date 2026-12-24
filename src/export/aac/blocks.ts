import { FRAME, SHORT, SHORT_COUNT } from './tables';

/** Values of window_sequence in the stream. */
export const LONG_BLOCK = 0;
export const START_BLOCK = 1;
export const SHORT_BLOCKS = 2;
export const STOP_BLOCK = 3;
export type BlockType = typeof LONG_BLOCK | typeof START_BLOCK | typeof SHORT_BLOCKS | typeof STOP_BLOCK;

/** Where the part of a window that its short blocks can resolve begins, counted from the start of the window. */
export const RESOLVED_FROM = (FRAME + SHORT) / 2;

/** How much louder than what came before a sound has to begin to count as an attack. */
const ATTACK_RATIO = 10;
/** Energy of 128 samples, scaled to 16 bits, below which an attack does not matter. */
const ATTACK_FLOOR = 1e6;
const MEMORY = 0.7;

/** Finds sudden sounds. Noise of the quantiser spreads over a whole block, so before a click it would be heard on its own. */
export class AttackDetector {
  private lastIn = 0;
  private lastOut = 0;
  private average = 0;

  /** Looks at the next 1024 samples and returns the first of the eight parts that holds an attack, or -1. */
  next(samples: Float64Array, from: number): number {
    let found = -1;
    let { lastIn, lastOut, average } = this;
    for (let part = 0; part < SHORT_COUNT; part++) {
      let energy = 0;
      const end = from + (part + 1) * SHORT;
      for (let i = end - SHORT; i < end; i++) {
        const x = samples[i]!;
        // A high-pass: a deep tone that swells is no attack.
        lastOut = 0.7548 * (x - lastIn) + 0.5095 * lastOut;
        lastIn = x;
        energy += lastOut * lastOut;
      }
      if (found < 0 && energy > ATTACK_FLOOR && energy > ATTACK_RATIO * average) found = part;
      average = MEMORY * average + (1 - MEMORY) * energy;
    }
    this.lastIn = lastIn;
    this.lastOut = Math.abs(lastOut) < 1e-20 ? 0 : lastOut;
    this.average = average;
    return found;
  }
}

/** The block type between its neighbours: the windows of successive blocks must fit together. */
export function blockType(previousShort: boolean, attack: boolean, nextAttack: boolean): BlockType {
  if (attack || (previousShort && nextAttack)) return SHORT_BLOCKS;
  if (previousShort) return STOP_BLOCK;
  return nextAttack ? START_BLOCK : LONG_BLOCK;
}

/**
 * Groups the short blocks around an attack in part `attack` of the window, or -1 without one. What comes before the
 * attack stays apart from it, as does the block in which it begins.
 */
export function groupBlocks(attack: number): number[] {
  const groups: number[] = [];
  const add = (blocks: number, most: number) => {
    for (let left = blocks; left > 0; left -= most) groups.push(Math.min(left, most));
  };
  if (attack < 0) return [4, 4];
  add(attack, 4);
  groups.push(1);
  if (attack + 1 < SHORT_COUNT) {
    const first = Math.min(2, SHORT_COUNT - attack - 1);
    groups.push(first);
    add(SHORT_COUNT - attack - 1 - first, 3);
  }
  return groups;
}
