import { Aligner } from './align';
import { Fft } from './fft';
import { StretchLayout } from './layout';
import { createSpectrum, Frame, land, powerOf, type Spectrum } from './phases';
import { layZones, TimeMap } from './time-map';
import { findTransients } from './transients';

/** Frames around either edge of a block, the one on the edge in the middle. They copy the source. */
const EDGE = 3;
/** Radians of phase that may be wrong per frame where the waveforms fit completely, down to none where they are ALIKE. */
const EASE = 1;
const ALIKE = 0.8;
/** Likeness above which a periodic sound is made to arrive in step at a place that is fixed, and the most it may take per sample. */
const IN_STEP = 0.9;
const MAX_NUDGE = 0.0015;
/** What the squared windows of the overlapping frames add up to. */
const WINDOW_SUM = 1.5;
/** A frame may be this far from its place, in seconds of source and of output, to join on well. */
const SOURCE_RANGE = 0.01;
const OUTPUT_RANGE = 0.015;
/** At low speeds a frame may go further, up to SOURCE_RANGE, where the waves are this much alike and so much more than nearby. */
const HELD = 0.95;
const WORTH_IT = 0.05;
/** Seconds that are compared to find that place. */
const COMPARED = 0.021;

/**
 * Changes the speed of sound and keeps its pitch: a phase vocoder that first looks for the place where the waveforms
 * fit, so that a voice keeps its pulses, and that copies attacks as they are.
 *
 * The output is cut into blocks on a fixed grid that starts at the beginning of the source. A block depends on the
 * source around it and on nothing else, not on what was played before. So a seek gives the same samples as playing
 * up to that place, and both parts of a split clip are pieces of the same sound. Blocks join without a trace
 * because around their edges the source is copied unchanged.
 */
export class Stretcher extends StretchLayout {
  private readonly fft: Fft;
  private readonly window: Float64Array;
  /** From one hop before the block to one hop after it. */
  private readonly frames: Frame[];
  private readonly scratch: Spectrum;

  constructor(rate: number, speed: number) {
    super(rate, speed);
    const { size, hop, blockLength } = this;
    this.fft = new Fft(size);
    this.window = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
    this.frames = Array.from({ length: blockLength / hop + 3 }, () => new Frame(size));
    this.scratch = createSpectrum(size);
  }

  /**
   * Output samples [block, block + 1) × blockLength, from the samples in sourceRange(block), one or two channels.
   * Gives way after every frame, for a caller that has other things to do.
   */
  *render(block: number, source: readonly Float32Array[]): Generator<void, Float32Array<ArrayBuffer>[]> {
    yield* this.analyse(block, source);
    land(this.frames.slice(EDGE - 1, 1 - EDGE));
    yield;
    return yield* this.synthesise(source.length);
  }

  /** Chooses the piece of source for every frame and works out how to join it on to the one before. */
  private *analyse(block: number, source: readonly Float32Array[]): Generator<void, void> {
    const { size, hop, frames, scratch } = this;
    const origin = this.sourceRange(block).from;
    const start = block * this.blockLength;
    const map = this.mapFor(start, source, origin);
    yield* this.place(map, start, source, origin);
    const power = new Float64Array(size / 2 + 1);
    const atAttack = new Float64Array(size / 2 + 1);

    for (const [index, frame] of frames.entries()) {
      const middle = start + (index - 1) * hop;
      const zone = map.zoneAt(middle);
      const before = frames[index - 1];
      this.transform(source, frame.source - origin, frame.spectrum);
      powerOf(frame.spectrum, frame.power);
      if (!before || index < EDGE || index > frames.length - EDGE) {
        frame.startAfresh();
      } else if (frame.source === before.source + hop) {
        frame.goOnFrom(before);
      } else {
        this.transform(source, frame.source - hop - origin, scratch);
        const ease = zone ? 0 : EASE * Math.max(0, (frame.likeness - ALIKE) / (1 - ALIKE));
        const distance = Math.abs(frame.source - frame.nudge - hop - before.source);
        frame.joinOnTo(before, scratch, powerOf(scratch, power), distance, ease);
      }
      if (before && zone && zone.transient !== null && middle - hop < zone.from) {
        // The first frame that the attack is in.
        this.transform(source, zone.transient - origin, scratch);
        powerOf(scratch, atAttack);
        this.transform(source, zone.transient - size / 2 - origin, scratch);
        frame.letIn(atAttack, powerOf(scratch, power));
      }
      yield;
    }
    // The next block has this frame too, at its plain level.
    frames.at(-EDGE)!.match.fill(1);
  }

  /**
   * Finds the piece of source for every frame. Between zones they are free to move a little to where the waveforms
   * fit. That usually does not end up in step with the next zone, whose place is fixed, so each frame since the last
   * one is moved by its share of the difference.
   */
  private *place(map: TimeMap, start: number, source: readonly Float32Array[], origin: number): Generator<void, void> {
    const { rate, speed, hop, frames } = this;
    const aligner = new Aligner(source, Math.round((COMPARED * rate) / 8) * 4);
    const range = Math.round(rate * Math.min(SOURCE_RANGE, OUTPUT_RANGE * speed));
    const landingRange = Math.round(rate * SOURCE_RANGE);
    let free = 0;
    for (const [index, frame] of frames.entries()) {
      const middle = start + (index - 1) * hop;
      const target = Math.round(map.at(middle));
      const before = frames[index - 1];
      frame.source = target;
      frame.likeness = 0;
      frame.nudge = 0;
      if (!before) continue;
      if (!map.zoneAt(middle)) {
        this.settle(frame, aligner, before.source + hop - origin, target - origin, range, landingRange);
        frame.source += origin;
        free++;
        yield;
        continue;
      }
      const goesOn = before.source + hop - origin;
      if (free > 0 && aligner.isPeriodic(goesOn, landingRange)) {
        const share = (aligner.align(goesOn, target - origin, landingRange) + origin - target) / free;
        if (aligner.likeness > IN_STEP && Math.abs(share) <= MAX_NUDGE * hop) {
          for (let i = 1; i <= free; i++) {
            const moved = frames[index - 1 - free + i]!;
            moved.source -= Math.round(share * i);
            moved.nudge = Math.round(share * (i - 1)) - Math.round(share * i);
          }
        }
      }
      free = 0;
    }
  }

  /**
   * Puts a frame where it joins on best to `model`, within `range` of its place. At low speeds that can be less than a
   * period of a low voice or a bass, which then may move further: less than one period of a held sound is not heard as
   * a delay, but a wave that does not fit is heard as a warble.
   */
  private settle(frame: Frame, aligner: Aligner, model: number, target: number, range: number, widest: number): void {
    frame.source = aligner.align(model, target, range);
    frame.likeness = aligner.likeness;
    if (range >= widest) return;
    // At the edge of the range the best place is probably beyond it.
    const needed = Math.abs(frame.source - target) < range ? frame.likeness + WORTH_IT : frame.likeness;
    if (needed >= 1) return;
    const further = aligner.align(model, target, widest);
    if (aligner.likeness <= Math.max(HELD, needed)) return;
    frame.source = further;
    frame.likeness = aligner.likeness;
  }

  private mapFor(start: number, source: readonly Float32Array[], origin: number): TimeMap {
    const { rate, speed, size, reach, blockLength } = this;
    const from = Math.floor((start - reach) * speed);
    const to = Math.ceil((start + blockLength + reach) * speed);
    const transients = findTransients(source, origin, from, to, rate, this.spacing);
    return new TimeMap(layZones(transients, [start, start + blockLength], speed, size / 2, this.hop), speed, this.recovery);
  }

  private *synthesise(channels: number): Generator<void, Float32Array<ArrayBuffer>[]> {
    const { size, hop, window, blockLength } = this;
    const out = Array.from({ length: channels }, () => new Float32Array(blockLength));
    const scale = 1 / (size * WINDOW_SUM);
    for (const [index, frame] of this.frames.entries()) {
      const { re, im } = frame.synthesise(this.fft, this.frames[index + 1]);
      const at = (index - 1) * hop - size / 2;
      const from = Math.max(0, -at);
      const to = Math.min(size, blockLength - at);
      for (const [c, data] of out.entries()) {
        const part = c === 0 ? re : im;
        for (let i = from; i < to; i++) data[at + i]! += part[i]! * window[i]! * scale;
      }
      yield;
    }
    return out;
  }

  /** The windowed source around `middle`, an index in the data. */
  private transform(source: readonly Float32Array[], middle: number, out: Spectrum): void {
    const { size, window } = this;
    const [left, right] = source as [Float32Array, Float32Array | undefined];
    const at = middle - size / 2;
    for (let i = 0; i < size; i++) {
      out.re[i] = left[at + i]! * window[i]!;
      out.im[i] = right ? right[at + i]! * window[i]! : 0;
    }
    this.fft.forward(out.re, out.im);
  }
}
