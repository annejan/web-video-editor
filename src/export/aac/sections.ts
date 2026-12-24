import { scaleFactorBook, spectrumBooks } from './codebooks';
import type { Layout } from './layout';
import { MAX_BANDS } from './layout';
import { BOOKS, IMPOSSIBLE, type Quantiser } from './quantiser';

/** The scale factor of a band that is left out. */
export const SILENT = -1;

const FOREVER = 1 << 28;
/** What a pair of lines without content costs with each book, times two. */
const ZERO_PAIR_2 = spectrumBooks.map((b, book) => {
  if (book === 0) return 0;
  if (book <= 4) return b.bits[book <= 2 ? 40 : 0]!;
  return 2 * b.bits[book <= 6 ? 40 : 0]!;
});
const BOOK_FIELD = 4;

/** Bits and escape value of the field with the length of a section. */
export const lengthField = (short: boolean): { bits: number; escape: number } => (short ? { bits: 3, escape: 7 } : { bits: 5, escape: 31 });

/**
 * Chooses the code book of every band. Neighbours with the same book form a section and share one header, so the
 * cheapest book for a band alone is not always the best one. Finds the optimum band by band.
 */
export class SectionChooser {
  private readonly cost = new Float64Array(BOOKS);
  private readonly from = new Uint8Array(MAX_BANDS * BOOKS);

  /** Fills `books` for the first `maxBand` bands of each group; returns the bits of the sections and the spectrum. */
  choose(quantiser: Quantiser, scaleFactors: Int32Array, maxBand: number, books: Uint8Array): number {
    const { layout } = quantiser;
    const { cost, from } = this;
    const { bits: lengthBits, escape } = lengthField(layout.short);
    const header = BOOK_FIELD + lengthBits;
    let total = 0;
    for (let g = 0; g < layout.groups.length; g++) {
      const first = g * layout.bandsPerGroup;
      if (maxBand === 0) continue;
      cost.fill(header);
      for (let b = first; b < first + maxBand; b++) {
        let best = 0;
        if (b > first) for (let k = 1; k < BOOKS; k++) if (cost[k]! < cost[best]!) best = k;
        const change = b > first ? cost[best]! + header : FOREVER;
        const scaleFactor = scaleFactors[b]!;
        const silent = scaleFactor === SILENT;
        const at = silent ? 0 : quantiser.lookAtBooks(b, scaleFactor) * BOOKS;
        const halfWidth = (layout.starts[b + 1]! - layout.starts[b]!) / 4;
        for (let k = 0; k < BOOKS; k++) {
          let own: number;
          // Without content but inside a section with a book, a band still sends a scale factor: "no change", one bit.
          if (silent) own = k === 0 ? 0 : ZERO_PAIR_2[k]! * halfWidth + 1;
          else {
            own = quantiser.bits[at + k]!;
            if (own === IMPOSSIBLE) own = FOREVER;
          }
          if (change < cost[k]!) {
            cost[k] = change + own;
            from[b * BOOKS + k] = best;
          } else {
            cost[k] = cost[k]! + own;
            from[b * BOOKS + k] = k;
          }
        }
      }
      let k = 0;
      for (let i = 1; i < BOOKS; i++) if (cost[i]! < cost[k]!) k = i;
      total += cost[k]!;
      let run = 0;
      for (let b = first + maxBand - 1; b >= first; b--) {
        books[b] = k;
        run++;
        const previous = from[b * BOOKS + k]!;
        if (previous !== k || b === first) {
          total += Math.floor(run / escape) * lengthBits;
          run = 0;
        }
        k = previous;
      }
    }
    return total;
  }
}

/** Calls `send` with the scale factor of every band that has a code book, in stream order. */
export function eachScaleFactor(
  layout: Layout, scaleFactors: Int32Array, books: Uint8Array, maxBand: number, send: (scaleFactor: number) => void,
): void {
  let last = globalGain(layout, scaleFactors, maxBand);
  for (let g = 0; g < layout.groups.length; g++) {
    const first = g * layout.bandsPerGroup;
    for (let b = first; b < first + maxBand; b++) {
      if (books[b] === 0) continue;
      if (scaleFactors[b] !== SILENT) last = scaleFactors[b]!;
      send(last);
    }
  }
}

/** The first scale factor; the others are sent as differences. */
export function globalGain(layout: Layout, scaleFactors: Int32Array, maxBand: number): number {
  for (let g = 0; g < layout.groups.length; g++) {
    for (let b = g * layout.bandsPerGroup, end = b + maxBand; b < end; b++) if (scaleFactors[b] !== SILENT) return scaleFactors[b]!;
  }
  return 0;
}

export function scaleFactorBits(layout: Layout, scaleFactors: Int32Array, books: Uint8Array, maxBand: number): number {
  let last = globalGain(layout, scaleFactors, maxBand);
  let bits = 0;
  eachScaleFactor(layout, scaleFactors, books, maxBand, (scaleFactor) => {
    bits += scaleFactorBook.bits[scaleFactor - last + 60]!;
    last = scaleFactor;
  });
  return bits;
}
