import { describe, expect, it } from 'vitest';
import { FrameGrid } from '../../src/media/frame-grid';

const RATE = 48000;
/** What Matroska makes of a time. */
const rounded = (sample: number) => Math.round((sample / RATE) * 1000) / 1000;
const sampleOf = (time: number) => time * RATE;

describe('FrameGrid', () => {
  it('gives every packet the same place, wherever reading begins', () => {
    // Opus in WebM: the first packet is cut short, the others are 20 ms.
    const grid = new FrameGrid();
    expect(sampleOf(grid.align(rounded(-20), 648, RATE))).toBeCloseTo(0);
    const second = sampleOf(grid.align(648 / RATE, 960, RATE));
    expect(second).toBeCloseTo(648);
    for (let n = 1; n < 5000; n += 37) {
      const start = 628 + n * 960;
      expect(sampleOf(grid.align(rounded(start), 960, RATE)), `packet ${n}`).toBeCloseTo(second + n * 960);
    }
  });

  it('works when the first read is in the middle, and for the start and the end of the file after that', () => {
    const grid = new FrameGrid();
    const first = sampleOf(grid.align(rounded(1024 * 500), 1024, RATE));
    expect(sampleOf(grid.align(rounded(1024 * 901), 1024, RATE)) - first).toBeCloseTo(1024 * 401);
    expect(sampleOf(grid.align(rounded(1024 * 3 - 700), 700, RATE)) - first).toBeCloseTo(1024 * 3 - 700 - 1024 * 500);
    expect(sampleOf(grid.align(rounded(1024 * 990), 300, RATE)) - first).toBeCloseTo(1024 * 490);
  });

  it('leaves sound alone that is really somewhere else', () => {
    const grid = new FrameGrid();
    grid.align(0, 1024, RATE);
    expect(sampleOf(grid.align((1024 * 7 + 400) / RATE, 1024, RATE))).toBeCloseTo(1024 * 7 + 400);
    // After a gap the packets go on from there.
    expect(sampleOf(grid.align((1024 * 9 + 420) / RATE, 1024, RATE))).toBeCloseTo(1024 * 9 + 400);
  });
});
