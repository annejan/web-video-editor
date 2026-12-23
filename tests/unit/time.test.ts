import { describe, expect, it } from 'vitest';
import { formatTimecode, framesToSeconds, parseTimecode, secondsToFrames } from '../../src/core/time';

const PAL = { num: 25, den: 1 };
const NTSC = { num: 30000, den: 1001 };

describe('time', () => {
  it('converts between frames and seconds', () => {
    expect(framesToSeconds(50, PAL)).toBe(2);
    expect(secondsToFrames(1.99, PAL)).toBe(50);
    for (const fps of [PAL, NTSC]) {
      for (let f = 0; f < 5000; f += 7) expect(secondsToFrames(framesToSeconds(f, fps), fps)).toBe(f);
    }
  });

  it('formats timecodes', () => {
    expect(formatTimecode(0, PAL)).toBe('00:00:00:00');
    expect(formatTimecode(25 * 3661 + 7, PAL)).toBe('01:01:01:07');
    expect(formatTimecode(29, NTSC)).toBe('00:00:00:29');
    expect(formatTimecode(30, NTSC)).toBe('00:00:01:00');
    expect(formatTimecode(-26, PAL)).toBe('-00:00:01:01');
    expect(formatTimecode(NaN, PAL)).toBe('00:00:00:00');
  });

  it.each([
    ['01:01:01:07', 25 * 3661 + 7],
    ['01:01:01;07', 25 * 3661 + 7],
    ['01:30', 25 * 90],
    ['90:00', 25 * 5400],
    ['1:00:00', 25 * 3600],
    ['0:01.5', 38],
    ['12.5', 313],
    ['12,5', 313],
    ['2s', 50],
    ['250', 250],
    ['+10', 10],
    ['-10', -10],
    [' 7 ', 7],
  ])('reads %s', (text, frames) => expect(parseTimecode(text, PAL)).toBe(frames));

  it.each(['', 'abc', '1:60', '1:60:00', '00:00:00:25', '1:2:3:4:5', '1e5', '--4', '12.5.3', ':'])('rejects "%s"', (text) =>
    expect(parseTimecode(text, PAL)).toBeNull());

  it('reads back what it writes', () => {
    for (const fps of [PAL, NTSC, { num: 60, den: 1 }]) {
      for (let f = 0; f < 200_000; f += 997) expect(parseTimecode(formatTimecode(f, fps), fps)).toBe(f);
    }
  });
});
