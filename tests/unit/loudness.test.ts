import { describe, expect, it } from 'vitest';
import { gainFor, LoudnessMeter } from '../../src/audio/loudness';
import { scaleAnimated } from '../../src/core/animated';
import { afterNormalise } from '../../src/export/normalise-mix';
import { decibels, RATE, sine } from './sound';

const level = (db: number) => 10 ** (db / 20);

/** The same in both channels, one part after the other. */
function measure(parts: { seconds: number; level: number }[], frequency = 1000, rate = RATE) {
  const meter = new LoudnessMeter(rate);
  for (const part of parts) {
    const data = sine(frequency, part.seconds, level(part.level), rate);
    // In pieces that fit nothing.
    for (let at = 0; at < data.length; at += 12_345) meter.add([data.subarray(at, at + 12_345), data.subarray(at, at + 12_345)]);
  }
  return meter.finish();
}

/** Test signals 1 to 5 of EBU Tech 3341, which allows 0.1 LU. */
describe('integrated loudness', { timeout: 30_000 }, () => {
  it.each([
    [[[20, -23]], -23], [[[20, -33]], -33],
    [[[10, -36], [60, -23], [10, -36]], -23],
    [[[10, -72], [10, -36], [60, -23], [10, -36], [10, -72]], -23],
    [[[20, -26], [20.1, -20], [20, -26]], -23],
  ] as [[number, number][], number][])('of %j is %d LUFS', (parts, expected) => {
    const { integrated } = measure(parts.map(([seconds, db]) => ({ seconds, level: db })));
    expect(Math.abs(integrated - expected)).toBeLessThan(0.1);
  });

  it('does not depend on the sample rate', () => {
    for (const rate of [32000, 44100, 96000]) expect(measure([{ seconds: 5, level: -23 }], 1000, rate).integrated).toBeCloseTo(-23, 1);
  });

  it('is there for sounds shorter than a block, and not for silence', () => {
    expect(measure([{ seconds: 0.25, level: -23 }]).integrated).toBeCloseTo(-23, 0);
    const silent = new LoudnessMeter(RATE);
    silent.add([new Float32Array(RATE), new Float32Array(RATE)]);
    expect(silent.finish()).toEqual({ integrated: -Infinity, truePeak: -Infinity });
    expect(new LoudnessMeter(RATE).finish()).toEqual({ integrated: -Infinity, truePeak: -Infinity });
  });
});

describe('true peak', () => {
  it('finds a peak that lies between two samples', () => {
    const data = Float32Array.from({ length: RATE }, (_, i) => 0.5 * Math.min(1, i / 9000, (RATE - i) / 9000) * Math.sin((Math.PI / 2) * i + Math.PI / 4));
    expect(decibels(data.reduce((most, v) => Math.max(most, Math.abs(v)), 0))).toBeCloseTo(-9.03, 1);
    const meter = new LoudnessMeter(RATE, 1);
    meter.add([data]);
    expect(meter.finish().truePeak).toBeCloseTo(-6.02, 1);
  });

  it('counts the very last sample', () => {
    const data = new Float32Array(RATE);
    data[data.length - 1] = -0.5;
    const meter = new LoudnessMeter(RATE, 1);
    meter.add([data]);
    expect(meter.finish().truePeak).toBeCloseTo(-6.02, 1);
  });
});

describe('normalising', () => {
  it('stops where the peaks reach the limit', () => {
    expect(gainFor({ integrated: -30, truePeak: -20 }, -16)).toEqual({ gain: 14, limitedByPeak: false });
    expect(gainFor({ integrated: -30, truePeak: -9 }, -16)).toEqual({ gain: 8, limitedByPeak: true });
    expect(gainFor({ integrated: -10, truePeak: 0 }, -23)).toEqual({ gain: -13, limitedByPeak: false });
    expect(gainFor({ integrated: -10, truePeak: 2 }, 'peak')).toEqual({ gain: -3, limitedByPeak: false });
  });

  it('leaves silence alone', () => {
    const silence = { integrated: -Infinity, truePeak: -Infinity };
    expect(afterNormalise(silence, -16)).toMatchObject({ gain: 1, after: silence });
    expect(afterNormalise({ integrated: -Infinity, truePeak: -80 }, -16)).toMatchObject({ gain: 1 });
  });

  it('keeps the course of the volume', () => {
    const volume = { value: 1, keyframes: [{ frame: 0, value: 0.5, easing: 'hold' as const }, { frame: 9, value: 2, easing: 'linear' as const }] };
    expect(scaleAnimated(volume, 0.5)).toEqual({ value: 0.5, keyframes: [{ frame: 0, value: 0.25, easing: 'hold' }, { frame: 9, value: 1, easing: 'linear' }] });
  });
});
