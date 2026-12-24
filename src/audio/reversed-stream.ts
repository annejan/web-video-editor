import type { AudioReader, AudioSegment } from '../core/contracts';
import { resample, resampleMargin } from './resample';
import type { SampleStream } from './segment-stream';
import { DECODER_RUN_UP, type SourceFormat, SourceReading } from './source-reading';

/** Seconds of source that are decoded at a time. */
const PIECE = 4;

/**
 * A segment that plays backwards, and whose pitch changes along with its speed. Sound can only be decoded forwards, so
 * the file is read in pieces, the last one first. The pieces lie on a grid that begins at the start of the file, and
 * each is decoded with a run-up: they join without a trace, and both parts of a split clip use the same samples.
 */
export class ReversedStream implements SampleStream {
  private readonly pieces = new Map<number, Promise<Float32Array[]>>();
  private format: SourceFormat | null = null;
  private reading: SourceReading | null = null;
  /** Reading is done piece by piece. */
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(
    private readonly reader: AudioReader,
    private readonly segment: Pick<AudioSegment, 'start' | 'end' | 'sourceIn' | 'speed'>,
    private readonly sampleRate: number,
  ) {}

  get first(): number { return Math.round(this.segment.start * this.sampleRate); }
  get end(): number { return Math.round(this.segment.end * this.sampleRate); }

  async render(from: number, to: number): Promise<Float32Array<ArrayBuffer>[]> {
    // The source's sample rate is needed before any position can be worked out, and the mix wants to know from the start
    // whether it gets mono or stereo. The sound may end long before the picture does, so the first piece can be empty.
    for (let index = this.pieceAt(from); !this.format && index >= this.pieceAt(this.end); index--) await this.piece(index);
    const { format } = this;
    if (!format) return [new Float32Array(to - from)];
    const step = this.step();
    const margin = resampleMargin(step);
    const top = this.sourceIndex(from);
    // The source around the samples that are wanted, with the last one in front. From there on nothing is different.
    const base = Math.ceil(top) + margin;
    const window = Array.from({ length: format.channels }, () =>
      new Float32Array(base - Math.floor(this.sourceIndex(to - 1)) + margin + 1));
    const lowest = base - window[0]!.length + 1;
    const length = PIECE * format.rate;
    for (let index = Math.floor(base / length); index >= Math.max(0, Math.floor(lowest / length)); index--) {
      const samples = await this.piece(index);
      const at = index * length;
      for (const [c, data] of samples.entries()) {
        const reversed = window[c]!;
        const last = Math.min(base, at + data.length - 1);
        for (let i = Math.max(lowest, at); i <= last; i++) reversed[base - i] = data[i - at]!;
      }
    }
    // The piece before is decoded while this one plays.
    const next = Math.floor((lowest - length / 2) / length);
    if (next >= 0 && lowest > this.sourceIndex(this.end)) this.piece(next).catch(() => {});
    return window.map((data) => {
      const out = new Float32Array(to - from);
      resample(data, base - top, step, out);
      return out;
    });
  }

  release(before: number): void {
    if (!this.format) return;
    const index = Math.ceil(this.sourceIndex(before)) + resampleMargin(this.step());
    for (const piece of this.pieces.keys()) if (piece * PIECE * this.format.rate > index) this.pieces.delete(piece);
  }

  dispose(): void {
    this.disposed = true;
    this.reading?.close();
    this.pieces.clear();
  }

  /** The piece that a timeline sample is in, also while the source's sample rate is not known. */
  private pieceAt(sample: number): number {
    const { start, sourceIn, speed } = this.segment;
    return Math.max(0, Math.floor((sourceIn - (sample / this.sampleRate - start) * speed) / PIECE));
  }

  /** Source samples per timeline sample. */
  private step(): number {
    return (this.segment.speed * (this.format?.rate ?? 0)) / this.sampleRate;
  }

  /**
   * Position in the source, in source samples, of a timeline sample. One step lower than going forwards from the same
   * place: a clip then has the same samples in both directions.
   */
  private sourceIndex(n: number): number {
    const { start, sourceIn, speed } = this.segment;
    const step = this.step();
    const base = (sourceIn + start * speed) * (this.format?.rate ?? 0) - step;
    // Both parts of a split clip must round the same way, so exactly half a sample must not be a matter of luck.
    return step === 1 ? Math.round(base - 1e-3) - n : base - n * step;
  }

  private piece(index: number): Promise<Float32Array[]> {
    let piece = this.pieces.get(index);
    if (!piece) {
      piece = this.queue.then(() => this.read(index));
      this.queue = piece.catch(() => {});
      this.pieces.set(index, piece);
      // Tried again when it is asked for the next time.
      piece.catch(() => this.pieces.delete(index));
    }
    return piece;
  }

  private async read(index: number): Promise<Float32Array[]> {
    if (this.disposed) return [];
    const from = index * PIECE;
    const reading = new SourceReading(
      this.reader, Math.max(0, from - DECODER_RUN_UP), from + PIECE + DECODER_RUN_UP, this.format,
    );
    this.reading = reading;
    try {
      await reading.begin();
      this.format ??= reading.format;
      const { format } = this;
      if (!format || this.disposed) return [];
      await reading.readTo((from + PIECE) * format.rate);
      return Array.from({ length: format.channels }, (_, c) => {
        const samples = new Float32Array(PIECE * format.rate);
        reading.copy(c, from * format.rate, samples);
        return samples;
      });
    } finally {
      reading.close();
    }
  }
}
