/** Seconds that a time stamp in whole milliseconds, less an origin that was rounded too, can be off. */
const TOLERANCE = 0.0015;

/**
 * Matroska and WebM round time stamps to a millisecond, so where a packet of sound seems to start depends on the one that
 * reading began with. Two pieces that were read apart would not fit together: a click. All packets but the first and
 * the last are equally long, however, so one time that is taken as right tells where all others belong.
 */
export class FrameGrid {
  /** In samples: a place where one packet ends and the next begins, and the length of a packet. */
  private border = 0;
  private length = 0;

  /** The time stamp in seconds, moved to the grid if it was near it. */
  align(timestamp: number, length: number, sampleRate: number): number {
    const start = Math.round(timestamp * sampleRate);
    const known = this.length > 0;
    if (length > this.length) this.length = length;
    const moved = known ? this.nearest(start, length, TOLERANCE * sampleRate) : null;
    if (moved !== null) return moved / sampleRate;
    // The first packet of a file can be cut short at its start, so its end is what counts.
    if (!known || length === this.length) this.border = start + length;
    return start / sampleRate;
  }

  private nearest(start: number, length: number, tolerance: number): number | null {
    const off = (at: number) => at - this.border - this.length * Math.round((at - this.border) / this.length);
    const error = off(start);
    if (Math.abs(error) <= tolerance) return start - error;
    const endError = length < this.length ? off(start + length) : Infinity;
    return Math.abs(endError) <= tolerance ? start - endError : null;
  }
}
