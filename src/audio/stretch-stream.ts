import type { AudioReader, AudioSegment } from '../core/contracts';
import { yieldToPage } from '../core/yield-to-page';
import { type SampleStream, SegmentStream } from './segment-stream';
import { stretchBlock } from './stretch/client';
import { StretchLayout } from './stretch/layout';

/** Seconds of source that are prepared at a time, and milliseconds of that work before the page gets a turn. */
const PIECE = 0.25;
const WORK_SLICE = 8;

/**
 * The same as a SegmentStream, for a segment that keeps its pitch at another speed. The sound comes in blocks on a
 * grid that belongs to the file and the speed, not to the segment, so the parts of a split clip use the same ones.
 */
export class StretchStream implements SampleStream {
  /** The file at its own speed; its sample n is at n / sampleRate seconds. */
  private readonly source: SegmentStream;
  private readonly layout: StretchLayout;
  private readonly blocks = new Map<number, Promise<Float32Array<ArrayBuffer>[]>>();
  /** Reading is done block by block. */
  private reading: Promise<unknown> = Promise.resolve();
  private readonly closing = new AbortController();
  /** Stretched sample = timeline sample + shift. */
  private readonly shift: number;
  private channelCount = 1;

  constructor(
    reader: AudioReader,
    private readonly segment: Pick<AudioSegment, 'start' | 'end' | 'sourceIn' | 'speed'>,
    private readonly sampleRate: number,
    private readonly stretch = stretchBlock,
  ) {
    const { start, end, sourceIn, speed } = segment;
    this.layout = new StretchLayout(sampleRate, speed);
    // Both parts of a split clip must round the same way, so exactly half a sample must not be a matter of luck.
    this.shift = Math.round((sourceIn / speed - start) * sampleRate - 1e-3);
    const last = this.blockAt(this.end - 1);
    this.source = new SegmentStream(
      reader, { start: 0, end: this.layout.sourceRange(last).to / sampleRate, sourceIn: 0, speed: 1 }, sampleRate,
    );
  }

  get first(): number { return Math.round(this.segment.start * this.sampleRate); }
  get end(): number { return Math.round(this.segment.end * this.sampleRate); }

  async render(from: number, to: number): Promise<Float32Array<ArrayBuffer>[]> {
    const { blockLength } = this.layout;
    const parts: { samples: Float32Array<ArrayBuffer>[]; at: number }[] = [];
    for (let index = this.blockAt(from); index * blockLength < to + this.shift; index++) {
      parts.push({ samples: await this.block(index), at: index * blockLength - this.shift - from });
    }
    // The next block is started when half of this one is used, so that playback does not have to wait for it.
    const next = this.blockAt(to + blockLength / 2);
    if (next <= this.blockAt(this.end - 1)) this.block(next).catch(() => {});
    const length = to - from;
    return Array.from({ length: this.channelCount }, (_, c) => {
      const out = new Float32Array(length);
      for (const { samples, at } of parts) {
        const data = samples[c];
        const start = Math.max(0, -at);
        const stop = Math.min(blockLength, length - at);
        if (data && stop > start) out.set(data.subarray(start, stop), at + start);
      }
      return out;
    });
  }

  release(before: number): void {
    const keep = this.blockAt(before);
    for (const index of this.blocks.keys()) if (index < keep) this.blocks.delete(index);
  }

  dispose(): void {
    this.closing.abort();
    this.source.dispose();
    this.blocks.clear();
  }

  private blockAt(sample: number): number {
    return Math.floor((sample + this.shift) / this.layout.blockLength);
  }

  private block(index: number): Promise<Float32Array<ArrayBuffer>[]> {
    let block = this.blocks.get(index);
    if (!block) {
      const source = this.reading.then(() => this.read(index));
      this.reading = source.catch(() => {});
      block = source.then((samples) => this.compute(index, samples));
      this.blocks.set(index, block);
      // Tried again when it is asked for the next time.
      block.catch(() => this.blocks.delete(index));
    }
    return block;
  }

  private async compute(block: number, source: Float32Array<ArrayBuffer>[]): Promise<Float32Array<ArrayBuffer>[]> {
    const { signal } = this.closing;
    if (signal.aborted) return [];
    this.channelCount = source.length;
    try {
      return await this.stretch({ rate: this.sampleRate, speed: this.segment.speed, block, source }, signal);
    } catch (error) {
      if (signal.aborted) return [];
      throw error;
    }
  }

  /** In pieces, because converting the sample rate of many seconds would hold up the page. */
  private async read(index: number): Promise<Float32Array<ArrayBuffer>[]> {
    const { from, to } = this.layout.sourceRange(index);
    const piece = Math.round(PIECE * this.sampleRate);
    let channels: Float32Array<ArrayBuffer>[] = [];
    let since = performance.now();
    for (let at = from; at < to && !this.closing.signal.aborted; at += piece) {
      const samples = await this.source.render(at, Math.min(to, at + piece));
      if (channels.length === 0) channels = samples.map(() => new Float32Array(to - from));
      for (const [c, data] of channels.entries()) data.set(samples[c]!, at - from);
      if (performance.now() - since < WORK_SLICE) continue;
      await yieldToPage();
      since = performance.now();
    }
    this.source.release(this.layout.sourceRange(index + 1).from);
    return channels;
  }
}

/** The samples of a segment at its speed, with or without the pitch that comes with that. */
export const createStream = (reader: AudioReader, segment: AudioSegment, sampleRate: number): SampleStream =>
  (segment.keepPitch ? new StretchStream(reader, segment, sampleRate) : new SegmentStream(reader, segment, sampleRate));
