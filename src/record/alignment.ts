/**
 * Where a recording belongs on the timeline. Two clocks are involved: the microphone's, which counts samples, and that
 * of the sound output, which playback follows. Both are compared with the clock of the page, and neither runs at
 * exactly its nominal speed. Single readings are out by some milliseconds, so everything is a median over many.
 */

/** Milliseconds over which readings are combined. */
const WINDOW = 1000;
/** Just after the start of playback the browser still corrects how late its sound is heard. */
const UNSETTLED_WINDOWS = 2;
/** Seconds of recording before a difference in speed can be told from the noise of the readings. */
const MIN_SPAN = 20;
/** Seconds that a difference in speed must add up to before it is worth correcting. */
const MIN_DRIFT = 0.008;
/** Real clocks are at most some hundreds of parts per million off. More is a device that was restarted. */
const MAX_DRIFT = 0.002;
/** Windows used for the slope; its cost goes with the square. */
const MAX_POINTS = 150;

export interface Fit {
  /** Timeline seconds of the first sample. */
  offset: number;
  /** What the microphone's clock is off by, as a share: a second of recording lasts 1 + drift seconds of the project. */
  drift: number;
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/** Medians of a series of readings, one per window. */
class Series {
  readonly windows = new Map<number, number>();
  private current = NaN;
  private values: number[] = [];

  add(time: number, value: number): void {
    const window = Math.floor(time / WINDOW);
    if (window !== this.current) {
      this.close();
      this.current = window;
    }
    this.values.push(value);
  }

  close(): void {
    if (this.values.length > 0) this.windows.set(this.current, median(this.values));
    this.values = [];
  }
}

export class Alignment {
  private readonly input = new Series();
  private readonly output = new Series();
  private readonly pace = new Series();

  /** Sound that is `seconds` into the recording was picked up at `time`, in milliseconds of the page's clock. */
  heard(seconds: number, time: number): void {
    this.input.add(time, time / 1000 - seconds);
  }

  /** Playback was at this position, in timeline seconds, at `time`. See `Player.position`. */
  played({ heard, sent }: { heard: number; sent: number }, time: number): void {
    this.output.add(time, heard - time / 1000);
    this.pace.add(time, sent - time / 1000);
  }

  /** Null as long as there is nothing to go by. */
  fit(): Fit | null {
    this.input.close();
    this.output.close();
    this.pace.close();
    let points: { at: number; offset: number; pace: number }[] = [];
    for (const [window, output] of this.output.windows) {
      const input = this.input.windows.get(window);
      // Seconds into the recording, and the timeline position that its start would have by this reading alone.
      if (input !== undefined) points.push({ at: ((window + 0.5) * WINDOW) / 1000 - input, offset: input + output, pace: input + this.pace.windows.get(window)! });
    }
    if (points.length === 0) return null;
    points = points.slice(Math.min(UNSETTLED_WINDOWS, points.length >> 1));
    const span = points.at(-1)!.at - points[0]!.at;
    const drift = span >= MIN_SPAN ? slope(points) : 0;
    const worthwhile = Math.abs(drift) * points.at(-1)!.at >= MIN_DRIFT && Math.abs(drift) <= MAX_DRIFT;
    if (!worthwhile) return { offset: median(points.map((p) => p.offset)), drift: 0 };
    return { offset: median(points.map((p) => p.offset - drift * p.at)), drift };
  }
}

/** The median of the slopes between all pairs: a few wild points do not matter to it. */
function slope(points: readonly { at: number; pace: number }[]): number {
  const step = Math.max(1, points.length / MAX_POINTS);
  const chosen = Array.from({ length: Math.min(points.length, MAX_POINTS) }, (_, i) => points[Math.floor(i * step)]!);
  const slopes: number[] = [];
  for (let i = 0; i < chosen.length; i++) {
    for (let j = i + 1; j < chosen.length; j++) slopes.push((chosen[j]!.pace - chosen[i]!.pace) / (chosen[j]!.at - chosen[i]!.at));
  }
  return median(slopes);
}

export interface Placement {
  /** Frame on the timeline. */
  start: number;
  /** Seconds in the recording. */
  sourceIn: number;
  sourceOut: number;
}

/**
 * The part of a recording that goes on the timeline, from the frame where playback began. `offset` is the timeline
 * position of its first sample, `end` that of the moment it was stopped, `length` how much there is, all in seconds.
 * Null when nothing was recorded after the start.
 */
export function placeRecording(a: { start: number; frame: number; offset: number; end: number; length: number }): Placement | null {
  const begin = a.start * a.frame;
  // Recording has begun before playback. If not quite, the clip starts at the first frame that there is sound for.
  const late = Math.max(0, Math.ceil((a.offset - begin) / a.frame - 1e-6));
  const sourceIn = Math.max(0, begin + late * a.frame - a.offset);
  const sourceOut = Math.min(a.length, a.end - a.offset);
  return sourceOut - sourceIn >= a.frame / 2 ? { start: a.start + late, sourceIn, sourceOut } : null;
}
