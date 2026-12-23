import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DecodeRun, type Decoded } from '../../src/media/decode-run';

/** Pictures numbered from `first`, one per second. Like a decoder in hardware it can lend out only `pool` at a time. */
class FakeDecoder {
  given = 0;
  open = 0;
  failsAt = Infinity;
  private returned: (() => void) | null = null;
  private stopped = false;
  constructor(private readonly first: number, private readonly count: number, private readonly pool = Infinity) {}

  source(): AsyncGenerator<Decoded, void, unknown> {
    const next = async (): Promise<IteratorResult<Decoded, void>> => {
      while (this.open >= this.pool && !this.stopped) await new Promise<void>((resolve) => { this.returned = resolve; });
      if (this.stopped || this.given >= this.count) return { done: true, value: undefined };
      const timestamp = this.first + this.given;
      if (timestamp >= this.failsAt) throw new Error('damaged');
      this.given++;
      this.open++;
      let closed = false;
      const close = (): void => {
        if (closed) throw new Error('closed twice');
        closed = true;
        this.open--;
        this.returned?.();
      };
      return { done: false, value: { timestamp, close } };
    };
    const stop = async (): Promise<IteratorResult<Decoded, void>> => {
      this.stopped = true;
      this.returned?.();
      return { done: true, value: undefined };
    };
    return { next, return: stop, throw: stop, [Symbol.asyncIterator]() { return this; }, [Symbol.asyncDispose]: async () => void stop() };
  }
}

const settle = async (): Promise<void> => { for (let i = 0; i < 300; i++) await Promise.resolve(); };

describe('DecodeRun', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('gives the picture shown at a time, and keeps those around it within its limits', async () => {
    const decoder = new FakeDecoder(10, 100);
    const run = new DecodeRun(decoder.source(), 10, { behind: 3, ahead: 5 });
    expect((await run.read(30.5))?.timestamp).toBe(30);
    await settle();
    expect(run.earliest).toBe(27);
    expect(run.reached).toBe(35);
    expect(decoder.open).toBe(9);
    expect(run.endOf(30.5)).toBe(31);
    // Back within what it kept.
    expect((await run.read(27))?.timestamp).toBe(27);
    run.close();
    expect(decoder.open).toBe(0);
  });

  it('shows the first picture before the start and the last one after the end', async () => {
    const run = new DecodeRun(new FakeDecoder(0, 4).source(), -Infinity, { behind: 2, ahead: 2 });
    expect((await run.read(-5))?.timestamp).toBe(0);
    expect((await run.read(99))?.timestamp).toBe(3);
    expect(run.endOf(99)).toBe(Infinity);
    run.close();
    const empty = new DecodeRun(new FakeDecoder(0, 0).source(), -Infinity, { behind: 2, ahead: 2 });
    expect(await empty.read(1)).toBeNull();
  });

  it('settles for a picture on the way once there is a hurry', async () => {
    const decoder = new FakeDecoder(0, 100, 4);
    const run = new DecodeRun(decoder.source(), 0, { behind: 8, ahead: 1 });
    const hurry = new AbortController();
    const read = run.read(50, hurry.signal);
    await settle();
    hurry.abort();
    expect((await read)?.timestamp).toBe(3);
    run.close();
    expect(decoder.open).toBe(0);
  });

  it('gives pictures back to a decoder that has run out of them', async () => {
    const decoder = new FakeDecoder(0, 100, 6);
    const run = new DecodeRun(decoder.source(), 0, { behind: 8, ahead: 1 });
    let found: number | undefined;
    void run.read(40).then((picture) => { found = picture?.timestamp; });
    for (let i = 0; i < 40 && found === undefined; i++) await vi.advanceTimersByTimeAsync(300);
    expect(found).toBe(40);
    run.close();
  });

  it('prefers looking ahead to looking back when the decoder is short of pictures', async () => {
    const run = new DecodeRun(new FakeDecoder(0, 200, 12).source(), 0, { behind: 8, ahead: 12 });
    for (let t = 0; t < 60; t++) {
      expect((await run.read(t))?.timestamp).toBe(t);
      await settle();
    }
    expect(run.reached - 59).toBeGreaterThanOrEqual(6);
    run.close();
  });

  it('gives what was decoded before a failure, and reports it only beyond that', async () => {
    const decoder = new FakeDecoder(0, 100);
    decoder.failsAt = 10;
    const run = new DecodeRun(decoder.source(), 0, { behind: 2, ahead: 5 });
    await run.read(5);
    await settle();
    expect(run.failed).toBe(true);
    expect((await run.read(8))?.timestamp).toBe(8);
    await expect(run.read(9)).rejects.toThrow('damaged');
    run.close();
    expect(decoder.open).toBe(0);
  });

  it('ends a waiting read when it is closed', async () => {
    const run = new DecodeRun(new FakeDecoder(0, 100, 2).source(), 0, { behind: 0, ahead: 1 });
    const read = run.read(50);
    run.close();
    expect(await read).toBeNull();
  });
});
