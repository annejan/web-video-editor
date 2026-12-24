import type { AudioReader, AudioSegment } from '../core/contracts';
import { yieldToPage } from '../core/yield-to-page';
import { ReversedStream } from './reversed-stream';
import { type SampleStream, SegmentStream } from './segment-stream';
import { BlockCache } from './stretch/block-cache';
import { stretchBlock } from './stretch/client';
import { StretchLayout } from './stretch/layout';

/** Seconds of source that are prepared at a time, and milliseconds of that work before the page gets a turn. */
const PIECE = 0.25;
const WORK_SLICE = 8;

/**
 * The same as a SegmentStream, for a segment that keeps its pitch at another speed. The sound comes in blocks on a
 * grid that belongs to the file and the speed, not to the segment, so the parts of a split clip use the same ones.
 * Backwards it is the same sound from end to start.
 */
export class StretchStream implements SampleStream {
  /** The file at its own speed; its sample n is at n / sampleRate seconds. */
  private source: SegmentStream | null = null;
  /** The block that `source` can go on with. */
  private following = 0;
  private readonly layout: StretchLayout;
  private readonly blocks = new Map<number, Promise<Float32Array<ArrayBuffer>[]>>();
  /** Reading is done block by block. */
  private reading: Promise<unknown> = Promise.resolve();
  private readonly closing = new AbortController();
  /** Stretched sample = timeline sample + shift; backwards it is shift - timeline sample. */
  private readonly shift: number;
  private readonly reversed: boolean;
  private channelCount = 1;

  constructor(
    private readonly reader: AudioReader,
    private readonly segment: Pick<AudioSegment, 'assetId' | 'start' | 'end' | 'sourceIn' | 'speed' | 'reversed'>,
    private readonly sampleRate: number,
    private readonly cache: BlockCache,
  ) {
    const { start, sourceIn, speed, reversed = false } = segment;
    this.layout = new StretchLayout(sampleRate, speed);
    this.reversed = reversed;
    // Both parts of a split clip must round the same way, so exactly half a sample must not be a matter of luck.
    this.shift = reversed
      ? Math.round((sourceIn / speed + start) * sampleRate - 1e-3) - 1 : Math.round((sourceIn / speed - start) * sampleRate - 1e-3);
  }

  get first(): number { return Math.round(this.segment.start * this.sampleRate); }
  get end(): number { return Math.round(this.segment.end * this.sampleRate); }

  async render(from: number, to: number): Promise<Float32Array<ArrayBuffer>[]> {
    const { blockLength } = this.layout;
    const length = to - from;
    // In the stretched sound, which always runs forwards.
    const low = Math.min(this.stretchedAt(from), this.stretchedAt(to - 1));
    const parts: { samples: Float32Array<ArrayBuffer>[]; at: number }[] = [];
    for (let index = Math.floor(low / blockLength); index * blockLength < low + length; index++) {
      const samples = await this.block(index);
      this.channelCount = Math.max(this.channelCount, samples.length);
      parts.push({ samples, at: index * blockLength - low });
    }
    this.prepare(to);
    return Array.from({ length: this.channelCount }, (_, c) => {
      const out = new Float32Array(length);
      for (const { samples, at } of parts) {
        const data = samples[c];
        const start = Math.max(0, -at);
        const stop = Math.min(blockLength, length - at);
        if (data && stop > start) out.set(data.subarray(start, stop), at + start);
      }
      return this.reversed ? out.reverse() : out;
    });
  }

  release(before: number): void {
    const keep = this.blockAt(before);
    for (const index of this.blocks.keys()) if (this.reversed ? index > keep : index < keep) this.blocks.delete(index);
  }

  dispose(): void {
    this.closing.abort();
    this.source?.dispose();
    this.blocks.clear();
  }

  private stretchedAt(sample: number): number {
    return this.reversed ? this.shift - sample : sample + this.shift;
  }

  /** The block that a timeline sample is in. */
  private blockAt(sample: number): number {
    return Math.floor(this.stretchedAt(sample) / this.layout.blockLength);
  }

  /** The next block is started when half of this one is used, so that playback does not have to wait for it. */
  private prepare(to: number): void {
    const next = this.blockAt(to + this.layout.blockLength / 2);
    const last = this.blockAt(this.end - 1);
    if (this.reversed ? next >= last : next <= last) this.block(next).catch(() => {});
  }

  private block(index: number): Promise<Float32Array<ArrayBuffer>[]> {
    let block = this.blocks.get(index);
    if (!block) {
      block = this.obtain(index);
      this.blocks.set(index, block);
      // Tried again when it is asked for the next time.
      block.catch(() => this.blocks.delete(index));
    }
    return block;
  }

  private async obtain(index: number): Promise<Float32Array<ArrayBuffer>[]> {
    const { cache, closing } = this;
    const key = [this.segment.assetId, this.segment.speed, this.sampleRate, index].join();
    for (let known = cache.get(key); known; known = cache.get(key)) {
      const samples = await known;
      if (closing.signal.aborted) return [];
      if (samples) return samples;
    }
    const source = this.reading.then(() => this.read(index));
    this.reading = source.catch(() => {});
    const made = source.then((samples) => this.compute(index, samples));
    cache.set(key, made);
    return (await made) ?? [];
  }

  /** Null when the stream was closed in the meantime. */
  private async compute(block: number, source: Float32Array<ArrayBuffer>[]): Promise<Float32Array<ArrayBuffer>[] | null> {
    const { signal } = this.closing;
    try {
      signal.throwIfAborted();
      return await stretchBlock({ rate: this.sampleRate, speed: this.segment.speed, block, source }, signal);
    } catch (error) {
      if (signal.aborted) return null;
      throw error;
    }
  }

  /** In pieces, because converting the sample rate of many seconds would hold up the page. */
  private async read(index: number): Promise<Float32Array<ArrayBuffer>[]> {
    const { from, to } = this.layout.sourceRange(index);
    const source = this.sourceFor(index);
    const piece = Math.round(PIECE * this.sampleRate);
    let channels: Float32Array<ArrayBuffer>[] = [];
    let since = performance.now();
    for (let at = from; at < to && !this.closing.signal.aborted; at += piece) {
      const samples = await source.render(at, Math.min(to, at + piece));
      if (channels.length === 0) channels = samples.map(() => new Float32Array(to - from));
      for (const [c, data] of channels.entries()) data.set(samples[c]!, at - from);
      if (performance.now() - since < WORK_SLICE) continue;
      await yieldToPage();
      since = performance.now();
    }
    this.following = index + 1;
    source.release(this.layout.sourceRange(index + 1).from);
    return channels;
  }

  /** Starts anew after blocks that came from the cache, because everything in between would be decoded otherwise. */
  private sourceFor(index: number): SegmentStream {
    // Backwards every block is a read of its own, because the one before it in the file comes next.
    if (this.source && this.following === index && !this.reversed) return this.source;
    this.source?.dispose();
    const end = this.layout.sourceRange(this.reversed ? index : this.blockAt(this.end - 1)).to / this.sampleRate;
    this.source = new SegmentStream(this.reader, { start: 0, end, sourceIn: 0, speed: 1 }, this.sampleRate);
    // Closed while this block was waiting for its turn.
    if (this.closing.signal.aborted) this.source.dispose();
    return this.source;
  }
}

/** The samples of a segment at its speed, with or without the pitch that comes with that. */
export const createStream = (reader: AudioReader, segment: AudioSegment, sampleRate: number, cache: BlockCache): SampleStream =>
  (segment.keepPitch ? new StretchStream(reader, segment, sampleRate, cache)
    : new (segment.reversed ? ReversedStream : SegmentStream)(reader, segment, sampleRate));
