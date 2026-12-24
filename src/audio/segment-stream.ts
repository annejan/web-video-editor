import type { AudioReader, AudioSegment } from '../core/contracts';
import { resample, resampleMargin } from './resample';

/** Decoders of lossy formats need a run-up before their output is right (Opus asks for 80 ms). */
const DECODER_RUN_UP = 0.1;
/** Matroska rounds time stamps to a millisecond. Buffers this close to the previous one's end follow it directly. */
const JOIN_TOLERANCE = 0.003;

interface Block {
  /** Index of the first sample, counted from the start of the source. */
  start: number;
  length: number;
  channels: Float32Array[];
}

/**
 * The samples of one audio segment on the timeline's own sample grid: sample n of the timeline is at
 * n / sampleRate seconds.
 */
export interface SampleStream {
  /** First timeline sample of the segment, and the one after its last. */
  readonly first: number;
  readonly end: number;
  /** Timeline samples [from, to), one array per channel (1 or 2). */
  render(from: number, to: number): Promise<Float32Array<ArrayBuffer>[]>;
  /** Nothing before this timeline sample will be asked for again. */
  release(before: number): void;
  dispose(): void;
}

/** Mono stays mono; everything above two channels is folded down to stereo with the usual weights. */
function toMonoOrStereo(buffer: AudioBuffer): Float32Array[] {
  const count = buffer.numberOfChannels;
  // Copies: the decoder may recycle its buffer.
  if (count <= 2) return Array.from({ length: count }, (_, c) => buffer.getChannelData(c).slice());
  const left = buffer.getChannelData(0).slice();
  const right = buffer.getChannelData(1).slice();
  const add = (channel: number, toLeft: number, toRight: number) => {
    if (channel >= count) return;
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < data.length; i++) {
      left[i]! += data[i]! * toLeft;
      right[i]! += data[i]! * toRight;
    }
  };
  const side = Math.SQRT1_2;
  if (count === 3) {
    add(2, side, side);
  } else if (count === 4) {
    add(2, side, 0);
    add(3, 0, side);
  } else {
    // Left, right, centre, (bass effects, left out,) then pairs of surround channels.
    add(2, side, side);
    for (let c = count === 5 ? 3 : 4; c < count; c += 2) {
      add(c, side, 0);
      add(c + 1, 0, side);
    }
  }
  return [left, right];
}

/**
 * A segment whose pitch changes along with its speed. Reads the source once, front to back; asking for something
 * already released starts a new read.
 */
export class SegmentStream implements SampleStream {
  private iterator: AsyncIterator<{ buffer: AudioBuffer; timestamp: number }> | null = null;
  private abort: AbortController | null = null;
  private blocks: Block[] = [];
  private sourceRate = 0;
  private channelCount = 1;
  /** Source samples before this index are gone. */
  private floor = 0;
  private exhausted = false;
  private disposed = false;

  constructor(
    private readonly reader: AudioReader,
    private readonly segment: Pick<AudioSegment, 'start' | 'end' | 'sourceIn' | 'speed'>,
    private readonly sampleRate: number,
  ) {}

  get first(): number { return Math.round(this.segment.start * this.sampleRate); }
  get end(): number { return Math.round(this.segment.end * this.sampleRate); }

  async render(from: number, to: number): Promise<Float32Array<ArrayBuffer>[]> {
    if (!this.iterator || (this.sourceRate > 0 && this.sourceIndex(from) - this.margin() < this.floor)) await this.open(from);
    const needed = Math.ceil(this.sourceIndex(to)) + this.margin();
    while (!this.exhausted && !this.disposed && this.bufferedTo() < needed) await this.pull();

    const out = Array.from({ length: this.channelCount }, () => new Float32Array(to - from));
    if (this.blocks.length === 0) return out;
    const step = this.step();
    const position = this.sourceIndex(from);
    const base = Math.floor(position) - this.margin();
    const span = Math.ceil(position + (to - from) * step) + this.margin() - base;
    const window = new Float32Array(span);
    for (let c = 0; c < out.length; c++) {
      window.fill(0);
      for (const block of this.blocks) {
        const data = block.channels[c] ?? block.channels[0]!;
        const lo = Math.max(base, block.start);
        const hi = Math.min(base + span, block.start + block.length);
        if (hi > lo) window.set(data.subarray(lo - block.start, hi - block.start), lo - base);
      }
      resample(window, position - base, step, out[c]!);
    }
    return out;
  }

  release(before: number): void {
    if (this.sourceRate === 0) return;
    const index = Math.floor(this.sourceIndex(before)) - this.margin();
    this.blocks = this.blocks.filter((b) => b.start + b.length > index);
    this.floor = Math.max(this.floor, index);
  }

  dispose(): void {
    this.disposed = true;
    this.close();
    this.blocks = [];
  }

  /** Source samples per timeline sample. */
  private step(): number {
    return (this.segment.speed * this.sourceRate) / this.sampleRate;
  }

  private margin(): number {
    return resampleMargin(this.step());
  }

  /** Position in the source, in source samples, of a timeline sample. */
  private sourceIndex(n: number): number {
    const { start, sourceIn, speed } = this.segment;
    const step = this.step();
    const base = (sourceIn - start * speed) * this.sourceRate;
    // At equal rates a shift of under half a sample is inaudible, and rounding it away keeps the samples untouched.
    return step === 1 ? Math.round(base) + n : base + n * step;
  }

  private bufferedTo(): number {
    const last = this.blocks.at(-1);
    return last ? last.start + last.length : -Infinity;
  }

  private async open(from: number): Promise<void> {
    this.close();
    this.blocks = [];
    this.exhausted = false;
    const { start, end, sourceIn, speed } = this.segment;
    const abort = new AbortController();
    this.abort = abort;
    const readFrom = Math.max(0, sourceIn + (from / this.sampleRate - start) * speed - DECODER_RUN_UP);
    const readTo = sourceIn + (end - start) * speed + DECODER_RUN_UP;
    this.iterator = this.reader.read(readFrom, readTo, abort.signal)[Symbol.asyncIterator]();
    // The source's sample rate is needed before any position can be worked out.
    while (this.blocks.length === 0 && !this.exhausted && !this.disposed) await this.pull();
    if (this.sourceRate > 0) this.floor = Math.floor(this.sourceIndex(from)) - this.margin();
  }

  private async pull(): Promise<void> {
    const iterator = this.iterator;
    if (!iterator) return;
    let result: IteratorResult<{ buffer: AudioBuffer; timestamp: number }>;
    try {
      result = await iterator.next();
    } catch (error) {
      this.exhausted = true;
      if (this.disposed) return;
      throw error;
    }
    if (this.iterator !== iterator || this.disposed) return;
    if (result.done) {
      this.exhausted = true;
      return;
    }
    const { buffer, timestamp } = result.value;
    if (buffer.length === 0) return;
    let channels = toMonoOrStereo(buffer);
    if (this.sourceRate === 0) {
      this.sourceRate = buffer.sampleRate;
      this.channelCount = channels.length;
    } else if (buffer.sampleRate !== this.sourceRate) {
      const step = buffer.sampleRate / this.sourceRate;
      channels = channels.map((data) => {
        const converted = new Float32Array(Math.round(data.length / step));
        resample(data, 0, step, converted);
        return converted;
      });
    }
    let start = Math.round(timestamp * this.sourceRate);
    const expected = this.bufferedTo();
    if (Math.abs(start - expected) <= JOIN_TOLERANCE * this.sourceRate) start = expected;
    this.blocks.push({ start, length: channels[0]!.length, channels });
  }

  private close(): void {
    this.abort?.abort();
    this.abort = null;
    // A generator that never started or already failed may reject here; there is nothing left to do then.
    this.iterator?.return?.().catch(() => {});
    this.iterator = null;
  }
}
