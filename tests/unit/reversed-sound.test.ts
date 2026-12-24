import { describe, expect, it } from 'vitest';
import { createStream } from '../../src/audio/stretch-stream';
import { BlockCache } from '../../src/audio/stretch/block-cache';
import type { AudioSegment } from '../../src/core/contracts';
import { evaluateAudio } from '../../src/core/evaluate';
import { ops } from '../../src/core/ops';
import type { Project } from '../../src/core/types';
import { clipAt, newProject, put } from './helpers';
import { clicks, noise, peak, RATE, roughness, sine } from './sound';
import { difference, FakeReader, material, play, segment } from './streams';

const DATA = material(20);
const reader = (data = DATA, rate = RATE) => new FakeReader([data], rate);

/** Twelve seconds from the middle of the file, on whole samples. */
const FORWARDS = segment({ start: 2, end: 14, sourceIn: 3, speed: 1, keepPitch: false });
const BACKWARDS: AudioSegment = { ...FORWARDS, sourceIn: 15, reversed: true };

describe('sound that plays backwards', { timeout: 30_000 }, () => {
  it('has exactly the samples that it has forwards, across the pieces that it is decoded in', async () => {
    const forwards = await play(reader(), FORWARDS);
    expect(forwards).toEqual(DATA.slice(3 * RATE, 15 * RATE));
    const backwards = await play(reader(), BACKWARDS);
    expect(difference(backwards, forwards.toReversed())).toBe(0);
    // After a jump, in blocks of another size.
    const from = 5.123 * RATE;
    expect(difference(await play(reader(), BACKWARDS, from, Infinity, 7001), backwards.subarray(from - 2 * RATE))).toBe(0);
  });

  it('keeps both channels', async () => {
    const other = noise(20);
    const stereo = new FakeReader([DATA, other]);
    expect(difference(await play(stereo, BACKWARDS), DATA.slice(3 * RATE, 15 * RATE).reverse())).toBe(0);
  });

  it.each([[1, 44100], [2, RATE], [0.3, 44100], [8, RATE]])('is the mirror image at speed %d from %d Hz', async (speed, rate) => {
    const data = DATA.subarray(0, 18 * rate);
    const length = Math.min(6, 12 / speed);
    const forwards = await play(reader(data.slice(), rate), { ...FORWARDS, speed, end: 2 + length });
    const backwards = await play(reader(data.slice(), rate), { ...BACKWARDS, speed, end: 2 + length, sourceIn: 3 + length * speed });
    expect(peak(backwards)).toBeGreaterThan(0.1);
    expect(difference(backwards, forwards.toReversed())).toBeLessThan(1e-5);
  });

  it('is the mirror image when it keeps its pitch', async () => {
    const part = { speed: 1.5, keepPitch: true, end: 10 };
    const forwards = await play(reader(), { ...FORWARDS, ...part });
    const backwards = await play(reader(), { ...BACKWARDS, ...part });
    expect(peak(backwards)).toBeGreaterThan(0.1);
    expect(difference(backwards, forwards.toReversed())).toBe(0);
    // An export asks for ten seconds at a time, which are several blocks.
    expect(difference(await play(reader(), { ...BACKWARDS, ...part }, -Infinity, Infinity, 10 * RATE), backwards)).toBe(0);
    const from = 6.6 * RATE;
    expect(difference(await play(reader(), { ...BACKWARDS, ...part }, from, Infinity, 7001), backwards.subarray(from - 2 * RATE))).toBe(0);
  });

  it.each([[1, true], [1.3, true], [1.3, false], [0.5, false]])('fits together after a split at speed %d (pitch kept: %s)', async (speed, keepPitch) => {
    // At 24 pictures a second and 44100 Hz a cut can be exactly half a sample off; at 23.976 hardly any is at a whole one.
    for (const num of [24000, 24024]) {
      let p: Project = ops.setSettings(put(newProject(), 'music', 'A1', 10, 330, 33), { fps: { num, den: 1001 } });
      p = ops.setReversed(ops.setSpeed(p, { id: clipAt(p, 'A1').id, speed, keepPitch }), { id: clipAt(p, 'A1').id, reversed: true });
      const [whole] = evaluateAudio(p);
      expect(whole!.reversed).toBe(true);
      const all = await play(reader(), whole!);
      const cuts = [31, 77, 130].map((offset) => clipAt(p, 'A1').start + offset);
      const parts = evaluateAudio(cuts.reduce((q, frame) => ops.splitAt(q, { frame }), p));
      expect(parts).toHaveLength(4);
      let at = 0;
      for (const part of parts) {
        const piece = await play(reader(), part);
        expect(difference(piece, all.subarray(at))).toBeLessThan(1e-6);
        at += piece.length;
      }
      expect(at).toBe(all.length);
    }
  });

  it.each([19200, 10 * RATE])('is not lost when it ends before the picture does, in blocks of %d', async (block) => {
    // The picture lasts until 12.5 s: at first there is no sound at all where the file is read.
    const sound = [DATA.slice(0, 11.5 * RATE), noise(11.5)];
    const whole = segment({ start: 0, end: 12.5, sourceIn: 12.5, speed: 1, keepPitch: false, reversed: true });
    const backwards = await play(new FakeReader(sound), whole, -Infinity, Infinity, block);
    expect(peak(backwards.subarray(0, RATE))).toBe(0);
    expect(difference(backwards.subarray(RATE), sound[0]!.toReversed())).toBe(0);
    const stream = createStream(new FakeReader(sound), whole, RATE, new BlockCache());
    expect(await stream.render(0, 4800)).toHaveLength(2);
    stream.dispose();
  });

  it('does not click where the pieces join, and is silent before the start of the file', async () => {
    const tone = await play(reader(sine(440, 20)), { ...BACKWARDS, end: 2 + 15 + 1 });
    expect(roughness(tone.subarray(0, 14.9 * RATE))).toBeLessThan(1.01 * roughness(sine(440, 1)));
    expect(peak(tone.subarray(15 * RATE))).toBe(0);
  });

  it('starts at the end when it is asked for in time order', async () => {
    const data = new Float32Array(20 * RATE);
    data.fill(0.8, 5 * RATE, 5 * RATE + 40);
    const [at] = clicks(await play(reader(data), BACKWARDS));
    expect(at).toBeCloseTo(10 - 40 / RATE, 4);
  });

  it('decodes each piece once', async () => {
    const counted = reader();
    await play(counted, BACKWARDS);
    expect(counted.pieces).toBeLessThan((12 + 4 * 2) * RATE / 1024);
  });
});
