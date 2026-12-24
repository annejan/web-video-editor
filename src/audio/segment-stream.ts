import type { AudioReader, AudioSegment } from '../core/contracts';
import { resample, resampleMargin } from './resample';
import { DECODER_RUN_UP, type SourceFormat, SourceReading } from './source-reading';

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

/**
 * A segment whose pitch changes along with its speed. Reads the source once, front to back; asking for something
 * already released starts a new read.
 */
export class SegmentStream implements SampleStream {
  private reading: SourceReading | null = null;
  private format: SourceFormat | null = null;
  /** Source samples before this index are gone. */
  private floor = 0;
  private disposed = false;

  constructor(
    private readonly reader: AudioReader,
    private readonly segment: Pick<AudioSegment, 'start' | 'end' | 'sourceIn' | 'speed'>,
    private readonly sampleRate: number,
  ) {}

  get first(): number { return Math.round(this.segment.start * this.sampleRate); }
  get end(): number { return Math.round(this.segment.end * this.sampleRate); }

  async render(from: number, to: number): Promise<Float32Array<ArrayBuffer>[]> {
    if (!this.reading || (this.format && this.sourceIndex(from) - this.margin() < this.floor)) await this.open(from);
    const { reading } = this;
    await reading?.readTo(Math.ceil(this.sourceIndex(to)) + this.margin());

    const out = Array.from({ length: this.format?.channels ?? 1 }, () => new Float32Array(to - from));
    if (!reading || !this.format) return out;
    const step = this.step();
    const position = this.sourceIndex(from);
    const base = Math.floor(position) - this.margin();
    const span = Math.ceil(position + (to - from) * step) + this.margin() - base;
    const window = new Float32Array(span);
    for (const [c, data] of out.entries()) {
      window.fill(0);
      reading.copy(c, base, window);
      resample(window, position - base, step, data);
    }
    return out;
  }

  release(before: number): void {
    if (!this.format) return;
    const index = Math.floor(this.sourceIndex(before)) - this.margin();
    this.reading?.drop(index);
    this.floor = Math.max(this.floor, index);
  }

  dispose(): void {
    this.disposed = true;
    this.reading?.close();
  }

  /** Source samples per timeline sample. */
  private step(): number {
    return (this.segment.speed * (this.format?.rate ?? 0)) / this.sampleRate;
  }

  private margin(): number {
    return resampleMargin(this.step());
  }

  /** Position in the source, in source samples, of a timeline sample. */
  private sourceIndex(n: number): number {
    const { start, sourceIn, speed } = this.segment;
    const step = this.step();
    const base = (sourceIn - start * speed) * (this.format?.rate ?? 0);
    // At equal rates a shift of under half a sample is inaudible, and rounding it away keeps the samples untouched.
    return step === 1 ? Math.round(base) + n : base + n * step;
  }

  private async open(from: number): Promise<void> {
    this.reading?.close();
    if (this.disposed) return;
    const { start, end, sourceIn, speed } = this.segment;
    const readFrom = Math.max(0, sourceIn + (from / this.sampleRate - start) * speed - DECODER_RUN_UP);
    const readTo = sourceIn + (end - start) * speed + DECODER_RUN_UP;
    const reading = new SourceReading(this.reader, readFrom, readTo, this.format);
    this.reading = reading;
    // The source's sample rate is needed before any position can be worked out.
    await reading.begin();
    this.format = reading.format;
    if (this.format) this.floor = Math.floor(this.sourceIndex(from)) - this.margin();
  }
}
