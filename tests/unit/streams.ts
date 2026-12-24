import { createStream } from '../../src/audio/stretch-stream';
import { BlockCache } from '../../src/audio/stretch/block-cache';
import type { AudioReader, AudioSegment } from '../../src/core/contracts';
import { addClicks, noise, RATE, sine } from './sound';

/** A decoder that gives pieces of 1024 samples, and remembers what it was asked for. */
export class FakeReader implements AudioReader {
  furthest = 0;
  pieces = 0;
  constructor(private readonly channels: Float32Array<ArrayBuffer>[], private readonly rate = RATE) {}

  async *read(start: number, end: number, signal?: AbortSignal): AsyncGenerator<{ buffer: AudioBuffer; timestamp: number }> {
    const length = this.channels[0]!.length;
    for (let at = Math.floor((start * this.rate) / 1024) * 1024; at < Math.min(length, end * this.rate); at += 1024) {
      if (signal?.aborted) return;
      const parts = this.channels.map((c) => c.slice(at, at + 1024));
      this.furthest = Math.max(this.furthest, (at + 1024) / this.rate);
      this.pieces++;
      yield {
        buffer: {
          length: parts[0]!.length, numberOfChannels: parts.length, sampleRate: this.rate, getChannelData: (c: number) => parts[c]!,
        } as unknown as AudioBuffer,
        timestamp: at / this.rate,
      };
    }
  }

  dispose(): void {}
}

export const segment = (a: Partial<AudioSegment>): AudioSegment => ({
  key: 'a', clipId: 'a', trackId: 't', assetId: 's', start: 0, end: 5, sourceIn: 0, speed: 1.5, keepPitch: true,
  gain: [], pan: [], effects: [], clipStartFrame: 0, ...a,
});

/** What playback does: small blocks, one after the other. */
export async function play(
  reader: AudioReader, part: AudioSegment, from = -Infinity, to = Infinity, block = 19200, cache = new BlockCache(),
): Promise<Float32Array> {
  const stream = createStream(reader, part, RATE, cache);
  const first = Math.max(from, stream.first);
  const last = Math.min(to, stream.end);
  const out = new Float32Array(last - first);
  for (let at = first; at < last; at += block) {
    out.set((await stream.render(at, Math.min(last, at + block)))[0]!, at - first);
    stream.release(Math.min(last, at + block));
  }
  stream.dispose();
  return out;
}

export const difference = (a: Float32Array, b: Float32Array) => a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i]!)), 0);

/** Something that never repeats: noise over a tone, and clicks. */
export function material(seconds: number): Float32Array<ArrayBuffer> {
  const data = sine(311, seconds, 0.2);
  noise(seconds, 0.05).forEach((v, i) => { data[i]! += v; });
  for (let t = 0.3; t < seconds - 0.1; t += 0.71) addClicks(data, [t]);
  return data;
}
