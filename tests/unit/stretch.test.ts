import { describe, expect, it } from 'vitest';
import { Fft } from '../../src/audio/stretch/fft';
import { Stretcher } from '../../src/audio/stretch/stretcher';
import { findTransients } from '../../src/audio/stretch/transients';
import { addClicks, clicks, decibels, lowString, noise, peak, pitch, pulses, RATE, repeats, rms, roughness, sharpness, sine } from './sound';

const SPEEDS = [0.25, 0.5, 0.8, 1.25, 1.5, 2, 4];

/** The whole of a sound at another speed. */
function stretch(source: Float32Array[], speed: number): Float32Array[] {
  const stretcher = new Stretcher(RATE, speed);
  const { blockLength } = stretcher;
  const length = Math.floor(source[0]!.length / speed);
  const out = source.map(() => new Float32Array(length));
  for (let block = 0; block * blockLength < length; block++) {
    const { from, to } = stretcher.sourceRange(block);
    const part = source.map((data) => {
      const padded = new Float32Array(to - from);
      padded.set(data.subarray(Math.max(0, from), Math.max(0, to)), Math.max(0, -from));
      return padded;
    });
    const work = stretcher.render(block, part);
    let step = work.next();
    while (!step.done) step = work.next();
    step.value.forEach((data, c) => out[c]!.set(data.subarray(0, length - block * blockLength), block * blockLength));
  }
  return out;
}

/** Without the first and last tenth of a second, where the sound starts and stops. */
const inner = (data: Float32Array) => data.subarray(RATE / 10, data.length - RATE / 10);

describe('Fft', () => {
  it('finds a frequency and gives the samples back', () => {
    const re = Float64Array.from({ length: 64 }, (_, i) => Math.cos((2 * Math.PI * 5 * i) / 64));
    const im = new Float64Array(64);
    const fft = new Fft(64);
    fft.forward(re, im);
    re.forEach((v, i) => expect(v).toBeCloseTo(i === 5 || i === 59 ? 32 : 0));
    fft.inverse(re, im);
    re.forEach((v, i) => expect(v / 64).toBeCloseTo(Math.cos((2 * Math.PI * 5 * i) / 64)));
  });
});

describe('findTransients', () => {
  it('finds clicks, and no held or swelling sound', () => {
    const data = sine(300, 2, 0.2);
    for (let i = 0; i < RATE / 2; i++) data[RATE + i]! *= 1 + i / RATE;
    addClicks(data, [0.4, 1.7]);
    const found = findTransients([data], 0, 0, data.length, RATE, 3072);
    expect(found).toHaveLength(2);
    expect(found[0]! / RATE).toBeCloseTo(0.4, 2);
    expect(found[1]! / RATE).toBeCloseTo(1.7, 2);
  });

  it('gives the same answer wherever reading starts', () => {
    const data = noise(2, 0.01);
    addClicks(data, [0.5, 0.53, 1.1]);
    const all = findTransients([data], 0, 20000, 60000, RATE, 3072);
    expect(all.length).toBeGreaterThan(0);
    expect(findTransients([data.subarray(12345)], 12345, 20000, 60000, RATE, 3072)).toEqual(all);
  });
});

describe.each(SPEEDS)('Stretcher at speed %s', { timeout: 30_000 }, (speed) => {
  // One joint between blocks.
  const seconds = 5 * speed;

  it('keeps the pitch and the level of tones', () => {
    for (const frequency of [100, 440, 3000]) {
      const [out] = stretch([sine(frequency, seconds)], speed);
      expect(Math.abs(pitch(inner(out!)) / frequency - 1)).toBeLessThan(0.003);
      for (let at = 0.1; at < 4.8; at += 0.1) {
        const part = out!.subarray(at * RATE, (at + 0.1) * RATE);
        expect(Math.abs(decibels(rms(part) / (0.5 * Math.SQRT1_2)))).toBeLessThan(0.25);
      }
    }
  });

  it('keeps the level of noise', () => {
    const source = noise(seconds);
    expect(Math.abs(decibels(rms(inner(stretch([source], speed)[0]!)) / rms(source)))).toBeLessThan(1);
  });

  it('puts every click in its place, once', () => {
    const source = sine(200, seconds, 0.05);
    const times: number[] = [];
    for (let t = 0.15; t < seconds - 0.1; t += Math.max(0.14, 0.31 * speed)) times.push(t);
    addClicks(source, times);
    const found = clicks(stretch([source], speed)[0]!);
    expect(found).toHaveLength(times.length);
    found.forEach((at, i) => expect(Math.abs(at - times[i]! / speed)).toBeLessThan(0.005));
  });

  it('has no breaks, not even between blocks', () => {
    const [out] = stretch([sine(150, seconds)], speed);
    expect(roughness(inner(out!))).toBeLessThan(1.5 * roughness(sine(150, 1)));
  });

  it('keeps what is between the channels', () => {
    const left = noise(seconds / 2, 0.1);
    sine(330, seconds / 2, 0.2).forEach((v, i) => { left[i]! += v; });
    const [a, b] = stretch([left, left.map((v) => -0.5 * v)], speed) as [Float32Array, Float32Array];
    expect(peak(a.map((v, i) => b[i]! + 0.5 * v))).toBeLessThan(1e-5);
  });
});

it.each([0.8, 1.25, 1.5, 2])('keeps the pulses of a voice sharp at speed %s', { timeout: 30_000 }, (speed) => {
  const source = pulses(110, 5 * speed);
  const [out] = stretch([source], speed);
  expect(sharpness(inner(out!)) / sharpness(source)).toBeGreaterThan(0.8);
});

it.each([0.25, 0.33, 0.5])('does not make a low voice or a bass warble at speed %s', { timeout: 30_000 }, (speed) => {
  // Whole samples in a period, from 60 Hz to 141 Hz.
  for (const period of [800, 700, 550, 490, 389, 340]) {
    const [out] = stretch([lowString(RATE / period, 4 * speed)], speed);
    expect(repeats(inner(out!), 5 * period), `period of ${period}`).toBeGreaterThan(0.95);
  }
});

it.each([60, 82.4])('keeps the pitch of %s Hz at the lowest speed', { timeout: 30_000 }, (frequency) => {
  const [out] = stretch([sine(frequency, 2)], 0.25);
  expect(Math.abs(pitch(inner(out!)) / frequency - 1)).toBeLessThan(0.003);
});

it('gives silence for silence', () => {
  expect(peak(stretch([new Float32Array(RATE)], 0.5)[0]!)).toBe(0);
});
