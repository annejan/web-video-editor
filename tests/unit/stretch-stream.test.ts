import { describe, expect, it } from 'vitest';
import { BlockCache } from '../../src/audio/stretch/block-cache';
import { createStream } from '../../src/audio/stretch-stream';
import type { AudioReader, AudioSegment } from '../../src/core/contracts';
import { evaluateAudio } from '../../src/core/evaluate';
import { ops } from '../../src/core/ops';
import { clipAt, newProject, put } from './helpers';
import { addClicks, clicks, noise, peak, pitch, RATE, roughness, sine } from './sound';

/** A decoder that gives pieces of 1024 samples, and remembers what it was asked for. */
class FakeReader implements AudioReader {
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

const segment = (a: Partial<AudioSegment>): AudioSegment => ({
  key: 'a', clipId: 'a', trackId: 't', assetId: 's', start: 0, end: 5, sourceIn: 0, speed: 1.5, keepPitch: true,
  gain: [], pan: [], effects: [], clipStartFrame: 0, ...a,
});

/** What playback does: small blocks, one after the other. */
async function play(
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

const difference = (a: Float32Array, b: Float32Array) => a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i]!)), 0);

/** Something that never repeats: noise over a tone, and clicks. */
function material(seconds: number): Float32Array<ArrayBuffer> {
  const data = sine(311, seconds, 0.2);
  noise(seconds, 0.05).forEach((v, i) => { data[i]! += v; });
  for (let t = 0.3; t < seconds - 0.1; t += 0.71) addClicks(data, [t]);
  return data;
}

describe('a stream that keeps the pitch', { timeout: 30_000 }, () => {
  it('gives the same sound after a seek, whatever the size of the blocks', async () => {
    const data = material(16);
    const part = segment({ start: 2, end: 11, sourceIn: 1.3 });
    const all = await play(new FakeReader([data]), part);
    expect(all).toHaveLength(9 * RATE);
    const from = 7.77 * RATE;
    const later = await play(new FakeReader([data]), part, from, Infinity, 7000);
    expect(difference(later, all.subarray(from - 2 * RATE))).toBe(0);
  });

  it('gives the same sound when the clip is split', async () => {
    let p = put(newProject(), 'music', 'A1', 10, 1000, 33);
    p = ops.updateClip(p, clipAt(p, 'A1').id, (c) => ({ ...c, name: 'whole' }));
    // 23.976 pictures a second: hardly any cut is at a whole sample.
    p = ops.setSettings(p, { fps: { num: 24000, den: 1001 } });
    p = ops.setSpeed(p, { id: clipAt(p, 'A1').id, speed: 1.3, keepPitch: true });
    p = ops.trimClip(p, { id: clipAt(p, 'A1').id, edge: 'end', delta: 200 - clipAt(p, 'A1').duration });
    const data = material(16);
    const [whole] = evaluateAudio(p);
    const all = await play(new FakeReader([data]), whole!);
    const cuts = [31, 77, 130].map((offset) => clipAt(p, 'A1').start + offset);
    const parts = evaluateAudio(cuts.reduce((q, frame) => ops.splitAt(q, { frame }), p));
    expect(parts).toHaveLength(4);
    const pieces = await Promise.all(parts.map((part) => play(new FakeReader([data]), part)));
    let at = 0;
    for (const piece of pieces) {
      expect(difference(piece, all.subarray(at))).toBe(0);
      at += piece.length;
    }
    expect(at).toBe(all.length);
  });

  it('stays in time to the end, also from a file with another sample rate', async () => {
    const rate = 44100;
    const data = new Float32Array(30 * rate);
    const times = Array.from({ length: 29 }, (_, i) => i + 0.5);
    for (const t of times) for (let i = 0; i < 44; i++) data[Math.round(t * rate) + i] = i % 4 < 2 ? 0.8 : -0.8;
    const speed = 1.5;
    const out = await play(new FakeReader([data], rate), segment({ start: 3, end: 22, sourceIn: 1, speed }));
    const wanted = times.map((t) => (t - 1) / speed).filter((t) => t > 0 && t < 19);
    const found = clicks(out);
    expect(found).toHaveLength(wanted.length);
    found.forEach((at, i) => expect(Math.abs(at - wanted[i]!)).toBeLessThan(0.005));
  });

  it('decodes only what it needs, and once', async () => {
    const reader = new FakeReader([sine(440, 120), sine(440, 120)]);
    const stream = createStream(reader, segment({ end: 80 }), RATE, new BlockCache());
    const [left, right] = await stream.render(0, 4800);
    expect(left).toEqual(right);
    // One block of 3.5 s at speed 1.5, and what surrounds it.
    expect(reader.furthest).toBeLessThan(8);
    stream.dispose();

    const second = new FakeReader([sine(440, 30)]);
    const out = await play(second, segment({ end: 18 }));
    expect(second.pieces).toBeLessThan((30 * RATE) / 1024 + 5);
    expect(pitch(out.subarray(RATE))).toBeCloseTo(440, 0);
    expect(roughness(out.subarray(RATE, 17 * RATE))).toBeLessThan(1.5 * roughness(sine(440, 1)));
  });

  it('makes a block once for clips from the same recording, also when the first one is closed halfway', async () => {
    const data = material(12);
    const cache = new BlockCache();
    const wanted = await play(new FakeReader([data]), segment({ end: 2 }));
    const first = createStream(new FakeReader([data]), segment({}), RATE, cache);
    const pending = first.render(0, 480);
    const reader = new FakeReader([data]);
    const other = play(reader, segment({ end: 2 }), -Infinity, Infinity, 19200, cache);
    first.dispose();
    await pending;
    expect(difference(await other, wanted)).toBe(0);
    expect(reader.pieces).toBeGreaterThan(0);

    const third = new FakeReader([data]);
    expect(difference(await play(third, segment({ end: 2 }), -Infinity, Infinity, 19200, cache), wanted)).toBe(0);
    expect(third.pieces).toBe(0);
  });

  it('is silent past the end of the file and after dispose()', async () => {
    const out = await play(new FakeReader([sine(440, 3)]), segment({ end: 5, speed: 1.5 }));
    expect(peak(out.subarray(2.1 * RATE))).toBeLessThan(1e-6);
    const stream = createStream(new FakeReader([sine(440, 30)]), segment({}), RATE, new BlockCache());
    const pending = stream.render(0, 480);
    stream.dispose();
    expect(peak((await pending)[0]!)).toBe(0);
  });

  it('changes the pitch without keepPitch', async () => {
    const out = await play(new FakeReader([sine(440, 9)]), segment({ keepPitch: false }));
    expect(pitch(out.subarray(4800, 4 * RATE))).toBeCloseTo(660, 0);
  });
});
