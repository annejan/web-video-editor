import { afterEach, describe, expect, it, vi } from 'vitest';
import { claimPriority, isPriorityClaimed } from '../../src/core/priority';
import { isHeavy } from '../../src/proxy/heavy';
import { expectedBytes, proxyBitrate, proxySize } from '../../src/proxy/size';

describe('the size of a proxy', () => {
  it.each([
    [{ width: 3840, height: 2160 }, { width: 960, height: 540 }],
    [{ width: 1080, height: 1920 }, { width: 540, height: 960 }],
    [{ width: 4096, height: 1716 }, { width: 960, height: 402 }],
    // A small one keeps its size, but for the odd line.
    [{ width: 641, height: 361 }, { width: 642, height: 362 }],
    [{ width: 320, height: 180 }, { width: 320, height: 180 }],
    [{ width: 8000, height: 3 }, { width: 960, height: 2 }],
  ])('of %o is %o', (original, size) => expect(proxySize(original)).toEqual(size));

  it('is told beforehand from the length and the number of pictures', () => {
    const uhd = { width: 3840, height: 2160 };
    // Measured: 30.5 MB for twenty seconds of a very busy picture.
    expect(expectedBytes(uhd, 30, 20) / 1e6).toBeCloseTo(27, 0);
    // Measured: 49.3 MB for four seconds, in which there are as many pictures as in 32 at the usual rate.
    expect(expectedBytes(uhd, 240, 4) / 1e6).toBeCloseTo(43.5, 0);
    expect(proxyBitrate(uhd, 240)).toBe(proxyBitrate(uhd, 60));
    expect(expectedBytes(uhd, 0, 20)).toBe(expectedBytes(uhd, 30, 20));
    expect(proxyBitrate({ width: 16, height: 16 }, 1)).toBe(100_000);
  });
});

describe('a heavy file', () => {
  it('leaves the decoder little time, or has its key frames far apart', () => {
    // As measured on a laptop: a telephone, 4K with a key frame every 250 pictures, 1080p at 50 Mbit/s, 720p.
    expect(isHeavy({ speed: 170, keyDistance: 30, fps: 30 })).toBe(false);
    expect(isHeavy({ speed: 150, keyDistance: 250, fps: 30 })).toBe(true);
    expect(isHeavy({ speed: 74, keyDistance: 30, fps: 30 })).toBe(true);
    expect(isHeavy({ speed: 360, keyDistance: 250, fps: 30 })).toBe(false);
    expect(isHeavy({ speed: 0, keyDistance: 250, fps: 30 })).toBe(false);
  });
});

describe('priority over work in the background', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lasts until the last claim is given back, each of them once', async () => {
    vi.stubGlobal('navigator', {});
    const [first, second] = [claimPriority(), claimPriority()];
    first();
    first();
    expect(await isPriorityClaimed()).toBe(true);
    second();
    expect(await isPriorityClaimed()).toBe(false);
  });

  it('is seen from other tabs', async () => {
    let held = [{ name: 'vidr-priority' }];
    vi.stubGlobal('navigator', { locks: { query: () => Promise.resolve({ held }) } });
    expect(await isPriorityClaimed()).toBe(true);
    held = [{ name: 'something else' }];
    expect(await isPriorityClaimed()).toBe(false);
  });
});
