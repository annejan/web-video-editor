import { describe, expect, it } from 'vitest';
import { AacEncoder } from '../../src/export/aac/encoder';
import { bandsOf, SAMPLE_RATES } from '../../src/export/aac/tables';
import { decode } from './aac-decoder';
import { readPacket } from './aac-reader';

type Signal = (n: number, channel: number) => number;

function planes(length: number, channels: number, signal: Signal): Float32Array[] {
  return Array.from({ length: channels }, (_, c) => Float32Array.from({ length }, (_, n) => signal(n, c)));
}

function encode(input: Float32Array[], sampleRate: number, bitrate: number, piece = 5000): Uint8Array[] {
  const encoder = new AacEncoder({ sampleRate, channels: input.length, bitrate });
  const packets: Uint8Array[] = [];
  for (let at = 0; at < input[0]!.length; at += piece) encoder.encode(input.map((p) => p.subarray(at, at + piece)), (p) => packets.push(p));
  encoder.flush((p) => packets.push(p));
  return packets;
}

function noise(seed: number): () => number {
  let state = seed;
  return () => ((state = (state * 16807) % 2147483647) / 2147483647) * 2 - 1;
}

/** Decibels of the input over the error, with the 1024 samples before the sound taken off. */
function quality(input: Float32Array, output: Float64Array, from = 0, to = input.length): number {
  let signal = 0;
  let error = 0;
  for (let i = from; i < to; i++) {
    signal += input[i]! ** 2;
    error += (input[i]! - output[i + 1024]!) ** 2;
  }
  return 10 * Math.log10(signal / error);
}

const music: Signal = (n, c) => 0.2 * Math.sin(n * 0.0576) + 0.1 * Math.sin(n * 0.151 + c) + 0.05 * Math.sin(n * 0.43 + c * 2)
  + 0.02 * Math.sin(n * n * 1e-6);

describe('the AAC encoder', () => {
  it('gives the sound back in time, with one packet before it', () => {
    const input = planes(10_000, 2, music);
    const packets = encode(input, 48000, 128_000);
    expect(packets.length).toBe(Math.ceil(10_000 / 1024) + 1);
    decode(packets, 48000).forEach((output, c) => expect(quality(input[c]!, output)).toBeGreaterThan(25));
  });

  it('does not depend on the pieces in which the sound comes', () => {
    const input = planes(6000, 2, music);
    expect(encode(input, 48000, 128_000, 77)).toEqual(encode(input, 48000, 128_000, 6000));
  });

  it.each([[1, 1], [1023, 1], [1024, 1], [1025, 2], [2048, 2]])('makes enough packets for %i samples', (samples, blocks) => {
    expect(encode(planes(samples, 1, music), 48000, 64_000).length).toBe(blocks + 1);
  });

  it('makes nothing out of nothing', () => {
    expect(encode(planes(0, 2, music), 48000, 128_000)).toEqual([]);
  });

  it.each(SAMPLE_RATES)('works at %i Hz, in mono and stereo', (sampleRate) => {
    for (const channels of [1, 2]) {
      const input = planes(8000, channels, (n, c) => 0.3 * Math.sin((n * 2 * Math.PI * 500) / sampleRate + c));
      const packets = encode(input, sampleRate, 64_000 * channels);
      decode(packets, sampleRate).forEach((output, c) => expect(quality(input[c]!, output)).toBeGreaterThan(25));
    }
  });

  it.each([[96_000], [128_000], [192_000], [320_000]])('keeps to %i bits per second', (bitrate) => {
    const random = noise(5);
    const input = planes(96_000, 2, (n, c) => music(n, c) + 0.05 * random());
    const bits = encode(input, 48000, bitrate).reduce((sum, p) => sum + p.length * 8, 0);
    // The last packets, and what is left in the reservoir.
    expect(Math.abs(bits - bitrate * 2)).toBeLessThan(12288 + bitrate * 0.01);
  });

  it.each([16_000, 128_000, 510_000])('never makes a packet too large, at %i bits per second', (bitrate) => {
    const random = noise(9);
    const input = planes(40_000, 2, (n) => (n % 9000 < 300 ? random() : 0.001 * random()) * (n > 30_000 ? 12 : 1));
    for (const packet of encode(input, 48000, bitrate)) {
      expect(packet.length * 8).toBeLessThanOrEqual(12288);
      readPacket(packet, bandsOf(48000));
    }
  });

  it('spends almost nothing on silence', () => {
    for (const packet of encode(planes(10_000, 2, () => 0), 48000, 320_000)) expect(packet.length).toBeLessThan(10);
  });

  it('takes any numbers', () => {
    const odd = [NaN, Infinity, -Infinity, 1e30, -1e30, 1e-42, 5];
    const packets = encode(planes(8000, 2, (n) => odd[n % odd.length]!), 48000, 128_000);
    for (const samples of decode(packets, 48000)) for (const x of samples) expect(Math.abs(x)).toBeLessThan(100);
  });

  it('keeps one side silent when the sound is on the other', () => {
    const input = planes(10_000, 2, (n, c) => (c === 0 ? music(n, 0) : 0));
    const [left, right] = decode(encode(input, 48000, 128_000), 48000);
    expect(quality(input[0]!, left!)).toBeGreaterThan(25);
    expect(right!.every((x) => x === 0)).toBe(true);
  });

  it('sends the same sound on both sides once', () => {
    const packets = encode(planes(10_000, 2, (n) => music(n, 0)), 48000, 128_000).map((p) => readPacket(p, bandsOf(48000)));
    for (const { channels } of packets) expect(channels[1]!.values.every((v) => v === 0)).toBe(true);
  });

  it('keeps the noise of a click from sounding before it', () => {
    const random = noise(3);
    const click = 5400;
    const input = planes(12_000, 1, (n) => (n < click ? 0 : 0.8 * random() * Math.exp((click - n) / 300)));
    const packets = encode(input, 48000, 64_000);
    expect(packets.map((p) => readPacket(p, bandsOf(48000)).windowSequence)).toContain(2);
    const [output] = decode(packets, 48000);
    const level = (from: number, to: number) => {
      let sum = 0;
      for (let i = from; i < to; i++) sum += output![i + 1024]! ** 2;
      return 10 * Math.log10(sum / (to - from) + 1e-12);
    };
    // Sound just before another is hidden by it for about 5 ms, 240 samples.
    expect(level(click, click + 200) - level(click - 1200, click - 260)).toBeGreaterThan(60);
  });
});
