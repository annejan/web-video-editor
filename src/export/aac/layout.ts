import { FRAME, SHORT, SHORT_COUNT } from './tables';

/**
 * How the 1024 lines of a packet are divided into scale factor bands. Short blocks that sound alike form a group that
 * shares its scale factors; in the stream the lines of a group are sorted by band first and by block second.
 */
export interface Layout {
  readonly short: boolean;
  /** Short blocks per group; a single 1 for a long block. */
  readonly groups: readonly number[];
  readonly bandsPerGroup: number;
  readonly bandCount: number;
  /** First line of each band in stream order, and the end of the last one. */
  readonly starts: Int32Array;
  /** Where each line in stream order is found among the blocks as they were transformed; null when nothing moves. */
  readonly order: Uint16Array | null;
}

/** The most bands a layout can have: eight groups of the fifteen bands that the lower sample rates have. */
export const MAX_BANDS = SHORT_COUNT * 15;

export function longLayout(bands: readonly number[]): Layout {
  const bandCount = bands.length - 1;
  return { short: false, groups: [1], bandsPerGroup: bandCount, bandCount, starts: Int32Array.from(bands), order: null };
}

export function shortLayout(bands: readonly number[], groups: readonly number[]): Layout {
  const bandsPerGroup = bands.length - 1;
  const bandCount = groups.length * bandsPerGroup;
  const starts = new Int32Array(bandCount + 1);
  const order = new Uint16Array(FRAME);
  let first = 0;
  let line = 0;
  let band = 0;
  for (const blocks of groups) {
    for (let b = 0; b < bandsPerGroup; b++) {
      starts[band++] = line;
      for (let block = first; block < first + blocks; block++) {
        for (let k = bands[b]!; k < bands[b + 1]!; k++) order[line++] = block * SHORT + k;
      }
    }
    first += blocks;
  }
  starts[band] = line;
  return { short: true, groups, bandsPerGroup, bandCount, starts, order };
}
