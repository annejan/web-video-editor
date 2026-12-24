/** Readings that are combined, about a fifth of a second. A single time stamp can be late without anything missing. */
const READINGS = 20;
/** Seconds that must be missing before silence is put in. */
const NOTICEABLE = 0.02;
/** No late time stamp any more: so much is really missing. */
const CERTAIN = 0.25;

/**
 * Finds sound that never arrived, because the computer was too busy, from the times of what did. It has to be made up
 * for, or everything after it would come too early.
 */
export class GapFinder {
  /** Where the next piece should begin, in seconds, going by the ones before it. */
  private expected: number | null = null;
  private late: number[] = [];

  /** Seconds that are missing before a piece that begins at `time`, both in seconds. */
  before(time: number, length: number): number {
    if (this.expected === null) {
      this.expected = time + length;
      return 0;
    }
    const late = time - this.expected;
    this.expected += length;
    this.late.push(late);
    if (late < CERTAIN && this.late.length < READINGS) return 0;
    const surely = late >= CERTAIN ? late : Math.min(...this.late);
    this.late = [];
    // Also follows a microphone whose clock is a little off.
    this.expected += surely;
    return surely > NOTICEABLE ? surely : 0;
  }
}
