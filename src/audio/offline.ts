import type { AudioReader, AudioSegment, MediaService } from '../core/contracts';
import { evaluateAudio } from '../core/evaluate';
import type { Project } from '../core/types';
import { compressorLatency, settlingTime } from './effects';
import { Mix, SegmentChain } from './graph';
import type { SampleStream } from './segment-stream';
import { BlockCache } from './stretch/block-cache';
import { createStream } from './stretch-stream';

const CHUNK_SECONDS = 10;
/** Chunks overlap by this and are blended, so that not even a trace of the filters' state shows at a seam. */
const OVERLAP_SECONDS = 0.02;

interface Voice {
  reader: AudioReader;
  stream: SampleStream;
}

export interface MixChunk {
  /** First sample, counted from the start of the range. */
  start: number;
  left: Float32Array<ArrayBuffer>;
  right: Float32Array<ArrayBuffer>;
}

/**
 * Renders a stretch of the timeline's sound, faster than real time and in pieces, so that the memory needed does
 * not depend on the length. The pieces add up to exactly `length` samples.
 */
export class MixRenderer {
  readonly length: number;
  private readonly first: number;
  private readonly segments: AudioSegment[];
  /** Samples rendered before each chunk and thrown away, so that filters and compressors have settled. */
  private readonly runUp: number;
  private readonly voices = new Map<string, Voice>();
  private readonly stretched = new BlockCache();
  private position = 0;
  private disposed = false;
  /** The previous chunk's overlap, to blend into the start of the next one. */
  private tail: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] | null = null;

  /** `from` and `to` in timeline seconds. */
  constructor(
    private readonly project: Project,
    private readonly media: Pick<MediaService, 'openAudio'>,
    private readonly sampleRate: number,
    from: number,
    to: number,
    /** Without the limiter, what is louder than full scale stays so. */
    private readonly limited = true,
  ) {
    this.first = Math.round(from * sampleRate);
    this.length = Math.round(to * sampleRate) - this.first;
    this.segments = evaluateAudio(project).filter((s) => s.end > from && s.start < to);
    this.runUp = Math.round(settlingTime(this.segments.flatMap((s) => s.effects)) * sampleRate);
  }

  get assetIds(): ReadonlySet<string> {
    return new Set(this.segments.map((s) => s.assetId));
  }

  /** The next piece, or null after the last one. */
  async next(): Promise<MixChunk | null> {
    if (this.position >= this.length) return null;
    const start = this.position;
    const end = Math.min(this.length, start + CHUNK_SECONDS * this.sampleRate);
    const overlap = end < this.length ? Math.round(OVERLAP_SECONDS * this.sampleRate) : 0;
    const [left, right] = await this.render(this.first + start, this.first + end + overlap);
    if (this.tail) {
      const [oldLeft, oldRight] = this.tail;
      for (let i = 0; i < Math.min(oldLeft.length, left.length); i++) {
        const mix = (i + 0.5) / oldLeft.length;
        left[i] = oldLeft[i]! + (left[i]! - oldLeft[i]!) * mix;
        right[i] = oldRight[i]! + (right[i]! - oldRight[i]!) * mix;
      }
    }
    const count = end - start;
    this.tail = overlap > 0 ? [left.slice(count), right.slice(count)] : null;
    this.position = end;
    return { start, left: left.subarray(0, count), right: right.subarray(0, count) };
  }

  dispose(): void {
    this.disposed = true;
    for (const key of [...this.voices.keys()]) this.close(key);
  }

  private async render(from: number, to: number): Promise<[Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>]> {
    const rate = this.sampleRate;
    const { fps } = this.project.settings;
    const begin = from - this.runUp;
    const active = this.segments.filter((s) => s.end * rate > begin && s.start * rate < to);
    if (active.length === 0) return [new Float32Array(to - from), new Float32Array(to - from)];

    const latency = this.limited ? Math.round(compressorLatency(rate) * rate) : 0;
    const ctx = new OfflineAudioContext(2, to - begin + latency, rate);
    const mix = new Mix(ctx, ctx.destination, this.limited);
    for (const track of this.project.tracks) {
      if (track.kind === 'audio') mix.setTrackVolume(track.id, track.volume, false);
    }
    for (const segment of active) {
      const voice = await this.voice(segment);
      const lo = Math.max(voice.stream.first, begin);
      const hi = Math.min(voice.stream.end, to);
      if (hi <= lo) continue;
      const samples = await voice.stream.render(lo, hi);
      new SegmentChain(mix, segment, fps, samples.length, -begin).play(samples, lo);
      // The next chunk's run-up starts here at the earliest.
      const keep = to - this.runUp - Math.round(OVERLAP_SECONDS * rate);
      if (voice.stream.end <= keep) this.close(segment.key);
      else voice.stream.release(keep);
    }
    const result = await ctx.startRendering();
    return [0, 1].map((c) => result.getChannelData(c).slice(this.runUp + latency)) as [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];
  }

  private async voice(segment: AudioSegment): Promise<Voice> {
    const existing = this.voices.get(segment.key);
    if (existing) return existing;
    const reader = await this.media.openAudio(segment.assetId);
    if (this.disposed) {
      reader?.dispose();
      throw new Error('The mix is closed.');
    }
    if (!reader) {
      const name = this.project.assets[segment.assetId]?.name ?? segment.assetId;
      throw new Error(`The sound of “${name}” cannot be read.`);
    }
    const voice = { reader, stream: createStream(reader, segment, this.sampleRate, this.stretched) };
    this.voices.set(segment.key, voice);
    return voice;
  }

  private close(key: string): void {
    const voice = this.voices.get(key);
    if (!voice) return;
    this.voices.delete(key);
    voice.stream.dispose();
    voice.reader.dispose();
  }
}
