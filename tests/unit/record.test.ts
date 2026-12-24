import { describe, expect, it } from 'vitest';
import { Alignment, placeRecording } from '../../src/record/alignment';
import { GapFinder } from '../../src/record/gaps';
import { decodeSamples, encodeSamples, HEADER_BYTES, samplesIn, wavHeader } from '../../src/record/wav';

/** A generator of its own, so that a failure can be repeated. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

interface Clocks {
  seconds: number;
  /** Parts per million that the microphone and the output run fast. */
  input: number;
  output: number;
  /** Timeline position of the first sample. */
  offset: number;
}

/** What the page would read during a recording: blocks of 10 ms from the microphone, ten looks a second at playback. */
function readings({ seconds, input, output, offset }: Clocks): Alignment {
  const next = random(7);
  const alignment = new Alignment();
  const origin = 5_000;
  for (let i = 0; i * 0.01 < seconds; i++) {
    // Microphone time is the number of samples over the nominal rate.
    const recorded = i * 0.01;
    const real = recorded / (1 + input * 1e-6);
    alignment.heard(recorded, origin + real * 1000 + (next() - 0.5) * 2 + (next() < 0.01 ? 30 : 0));
  }
  for (let t = 0.4; t < seconds; t += 0.1) {
    // The browser finds out about the delay of its output in the first second.
    const settling = t < 1.4 ? 0.04 : 0;
    const sent = offset + t * (1 + output * 1e-6);
    // Its opinion about that delay goes up and down, by itself.
    const guess = 0.005 * Math.sin(t / 25);
    alignment.played({ heard: sent + settling + guess + (next() - 0.5) * 0.02, sent: sent + 0.03 + (next() - 0.5) * 0.01 }, origin + t * 1000);
  }
  return alignment;
}

describe('the place of a recording', () => {
  it('is found within some milliseconds when the clocks agree', () => {
    for (const seconds of [8, 60]) {
      const { offset, drift } = readings({ seconds, input: 0, output: 0, offset: 12.345 }).fit()!;
      expect(Math.abs(offset - 12.345)).toBeLessThan(seconds === 8 ? 0.003 : 0.005);
      expect(drift).toBe(0);
    }
  });

  it.each([[120, 0], [-150, 100], [0, 300], [-60, -20]])('follows clocks that are %i and %i ppm off', (input, output) => {
    const seconds = 900;
    const { offset, drift } = readings({ seconds, input, output, offset: 3 }).fit()!;
    const real = (recorded: number) => recorded / (1 + input * 1e-6);
    for (const recorded of [0, 300, 899]) {
      const right = 3 + real(recorded) * (1 + output * 1e-6);
      expect(Math.abs(offset + recorded * (1 + drift) - right)).toBeLessThan(0.005);
    }
  });

  it('leaves the samples alone when the difference cannot be heard', () => {
    expect(readings({ seconds: 60, input: 20, output: 0, offset: 0 }).fit()!.drift).toBe(0);
  });

  it('does not take a device that stumbled for a clock that is off', () => {
    const alignment = readings({ seconds: 40, input: 5000, output: 0, offset: 0 });
    expect(alignment.fit()!.drift).toBe(0);
  });

  it('is unknown without readings of both', () => {
    const alignment = new Alignment();
    expect(alignment.fit()).toBeNull();
    alignment.heard(0, 1000);
    expect(alignment.fit()).toBeNull();
    alignment.played({ heard: 4, sent: 4.1 }, 1200);
    expect(alignment.fit()!.offset).toBeCloseTo(3.8, 9);
  });
});

describe('sound that never arrived', () => {
  const piece = 0.01;
  /** Seconds put in, for pieces that begin at these times. */
  const found = (times: number[]) => {
    const gaps = new GapFinder();
    return times.map((time) => gaps.before(time, piece)).reduce((sum, v) => sum + v, 0);
  };
  const even = Array.from({ length: 500 }, (_, i) => 3 + i * piece);

  it('is not seen in time stamps that jitter or drift', () => {
    const next = random(3);
    expect(found(even)).toBe(0);
    expect(found(even.map((t) => t + next() * 0.015))).toBe(0);
    expect(found(even.map((t, i) => (i % 50 === 9 ? t + 0.1 : t)))).toBe(0);
    expect(found(even.map((t) => t * 1.001))).toBe(0);
  });

  it('is made up for', () => {
    expect(found(even.map((t, i) => (i > 200 ? t + 0.05 : t)))).toBeCloseTo(0.05, 3);
    expect(found(even.map((t, i) => (i > 200 ? t + 2 : t)))).toBeCloseTo(2, 9);
  });
});

describe('the clip of a recording', () => {
  const frame = 1 / 25;

  it('starts where playback did, however early the recording began', () => {
    expect(placeRecording({ start: 50, frame, offset: 1.6, end: 5, length: 3.5 }))
      .toEqual({ start: 50, sourceIn: expect.closeTo(0.4, 9), sourceOut: expect.closeTo(3.4, 9) });
  });

  it('starts at a later frame when there is no sound for the first ones', () => {
    const { start, sourceIn } = placeRecording({ start: 50, frame, offset: 2.05, end: 5, length: 9 })!;
    expect(start).toBe(52);
    expect(sourceIn).toBeCloseTo(0.03, 9);
  });

  it('is not made of nothing', () => {
    expect(placeRecording({ start: 50, frame, offset: 1.6, end: 2.01, length: 9 })).toBeNull();
    expect(placeRecording({ start: 0, frame, offset: -1, end: 9, length: 0.5 })).toBeNull();
  });
});

describe('WAV files', () => {
  it('keep 24 bits exactly', () => {
    const samples = Float32Array.from([0, 1 / 2 ** 23, -1 / 2 ** 23, 0.5, -0.5, 0.123456, -1, 1, 2, -3]);
    const back = decodeSamples(encodeSamples(samples));
    expect([...back.subarray(0, 5)]).toEqual([...samples.subarray(0, 5)]);
    expect(Math.abs(back[5]! - samples[5]!)).toBeLessThanOrEqual(2 ** -24);
    expect([...back.subarray(6)]).toEqual([-1, 1 - 2 ** -23, 1 - 2 ** -23, -1]);
  });

  it('say how long they are, also with an odd number of bytes', () => {
    const view = new DataView(wavHeader(48000, 3).buffer);
    expect(view.getUint32(40, true)).toBe(9);
    expect(view.getUint32(4, true)).toBe(36 + 10);
    expect(view.getUint32(24, true)).toBe(48000);
    expect(new DataView(wavHeader(48000, null).buffer).getUint32(40, true)).toBe(0xffffffff);
    expect(samplesIn(HEADER_BYTES + 10)).toBe(3);
    expect(samplesIn(10)).toBe(0);
  });
});
