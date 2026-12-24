import type { AudioReader } from '../core/contracts';
import { resample } from './resample';

/** Decoders of lossy formats need a run-up before their output is right (Opus asks for 80 ms). */
export const DECODER_RUN_UP = 0.1;
/** Matroska rounds time stamps to a millisecond. Buffers this close to the previous one's end follow it directly. */
const JOIN_TOLERANCE = 0.003;

interface Block {
  /** Index of the first sample, counted from the start of the source. */
  start: number;
  length: number;
  channels: Float32Array[];
}

/** What the first buffer of a file tells. A file that changes halfway is converted to it. */
export interface SourceFormat {
  rate: number;
  channels: number;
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

/** One stretch of a file, read front to back, as samples at the file's own rate. */
export class SourceReading {
  /** Null until the first buffer has come. */
  format: SourceFormat | null;
  exhausted = false;
  private blocks: Block[] = [];
  private closed = false;
  private readonly abort = new AbortController();
  private readonly iterator: AsyncIterator<{ buffer: AudioBuffer; timestamp: number }>;

  /** `from` and `to` in source seconds; `format` if it is known from an earlier reading. */
  constructor(reader: AudioReader, from: number, to: number, format: SourceFormat | null) {
    this.format = format;
    this.iterator = reader.read(from, to, this.abort.signal)[Symbol.asyncIterator]();
  }

  /** The index after the last sample that has been read; -Infinity before the first. */
  get reached(): number {
    const last = this.blocks.at(-1);
    return last ? last.start + last.length : -Infinity;
  }

  /** Reads until there is something, or nothing more to come. */
  async begin(): Promise<void> {
    while (this.blocks.length === 0 && !this.exhausted) await this.pull();
  }

  /** Reads until sample `index` is there, or nothing more to come. */
  async readTo(index: number): Promise<void> {
    while (this.reached < index && !this.exhausted) await this.pull();
  }

  /** Fills `out` with the samples from `from` on. What is not there is left as it is. */
  copy(channel: number, from: number, out: Float32Array): void {
    for (const block of this.blocks) {
      const data = block.channels[channel] ?? block.channels[0]!;
      const lo = Math.max(from, block.start);
      const hi = Math.min(from + out.length, block.start + block.length);
      if (hi > lo) out.set(data.subarray(lo - block.start, hi - block.start), lo - from);
    }
  }

  /** Forgets the samples before `index`. */
  drop(index: number): void {
    this.blocks = this.blocks.filter((b) => b.start + b.length > index);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.exhausted = true;
    this.blocks = [];
    this.abort.abort();
    // A generator that never started or already failed may reject here; there is nothing left to do then.
    this.iterator.return?.().catch(() => {});
  }

  private async pull(): Promise<void> {
    let result: IteratorResult<{ buffer: AudioBuffer; timestamp: number }>;
    try {
      result = await this.iterator.next();
    } catch (error) {
      this.exhausted = true;
      if (this.closed) return;
      throw error;
    }
    if (this.closed) return;
    if (result.done) {
      this.exhausted = true;
      return;
    }
    const { buffer, timestamp } = result.value;
    if (buffer.length === 0) return;
    let channels = toMonoOrStereo(buffer);
    this.format ??= { rate: buffer.sampleRate, channels: channels.length };
    const { rate } = this.format;
    if (buffer.sampleRate !== rate) {
      const step = buffer.sampleRate / rate;
      channels = channels.map((data) => {
        const converted = new Float32Array(Math.round(data.length / step));
        resample(data, 0, step, converted);
        return converted;
      });
    }
    let start = Math.round(timestamp * rate);
    const expected = this.reached;
    if (Math.abs(start - expected) <= JOIN_TOLERANCE * rate) start = expected;
    this.blocks.push({ start, length: channels[0]!.length, channels });
  }
}
