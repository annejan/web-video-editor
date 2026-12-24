import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pace } from '../../src/core/contracts';
import { BackwardRun, type BackwardSource } from '../../src/media/backward-run';
import type { Decoded } from '../../src/media/decode-run';

interface Options {
  /** Time stamps in order. */
  times: number[];
  /** Pictures between two key frames. */
  group: number;
  room: number;
  /** Pictures decoded per second by each decoder. */
  speed?: number;
  failsAt?: number;
}

/** A film whose pictures can only be reached from the key frame before them. Counts what is decoded and held. */
class FakeFilm implements BackwardSource<Decoded> {
  decoded = 0;
  held = 0;
  most = 0;
  decoders = 0;
  constructor(private readonly o: Options) {}

  room(): number { return this.o.room; }
  /** Another stream takes its part of the memory, or gives it back. */
  share(room: number): void { this.o.room = room; }
  seen(): void {}

  async keyBefore(t: number): Promise<number | null> {
    const index = this.o.times.findLastIndex((time) => time <= t);
    return index < 0 ? null : this.o.times[index - (index % this.o.group)]!;
  }

  async *open(from: number, to: number): AsyncGenerator<Decoded, void, unknown> {
    const { times, group, speed, failsAt = Infinity } = this.o;
    this.decoders++;
    try {
      const first = Math.max(0, times.findLastIndex((time) => time <= from));
      for (let i = first - (first % group); i < times.length && times[i]! < to; i++) {
        if (times[i]! >= failsAt) throw new Error('damaged');
        this.decoded++;
        if (speed && this.decoded % 8 === 0) await new Promise((resolve) => setTimeout(resolve, 8000 / speed));
        if (i < first) continue;
        this.most = Math.max(this.most, ++this.held);
        let closed = false;
        yield {
          timestamp: times[i]!,
          close: () => {
            if (closed) throw new Error('closed twice');
            closed = true;
            this.held--;
          },
        };
      }
    } finally {
      this.decoders--;
    }
  }
}

const regular = (count: number, rate = 30): number[] => Array.from({ length: count }, (_, i) => i / rate);
/** The time a quarter into picture n. */
const at = (n: number): number => (n + 0.25) / 30;
const BACK: Pace = { step: -1 / 30 };

describe('BackwardRun', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it.each([[600, 250, 82, 4], [600, 600, 82, 7.5], [300, 250, 20, 13], [200, 12, 40, 1.6], [90, 1, 40, 1.1]])(
    'gives all of %d pictures with a key frame every %d in %d places, decoding each at most %d times',
    async (count, group, room, times) => {
      const film = new FakeFilm({ times: regular(count), group, room });
      const run = new BackwardRun(film, 1 / 30);
      for (let n = count - 1; n >= 0; n--) {
        const shown = await run.read(at(n), BACK);
        expect(shown!.picture.timestamp).toBe(n / 30);
        expect(shown!.exact).toBe(true);
        await vi.advanceTimersByTimeAsync(1);
      }
      expect(film.most).toBeLessThanOrEqual(room + 4);
      expect(film.decoded / count).toBeLessThan(times);
      run.close();
      await vi.advanceTimersByTimeAsync(1);
      expect([film.held, film.decoders]).toEqual([0, 0]);
    },
  );

  it('gives the right pictures of a film with irregular times', async () => {
    let time = 0;
    // Slow at first, then ten times as many pictures in the same time.
    const times = Array.from({ length: 400 }, (_, i) => { time += i < 60 ? 0.2 : 0.02 + (i % 3) * 0.005; return time; });
    const film = new FakeFilm({ times, group: 90, room: 30 });
    const run = new BackwardRun(film, 0.2);
    for (let t = time; t > 0; t -= 0.017) {
      const shown = await run.read(t, { step: -0.017 });
      expect(shown!.picture.timestamp).toBe(times.findLast((x) => x <= t) ?? times[0]);
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(film.most).toBeLessThanOrEqual(34);
    run.close();
  });

  it('keeps only what a faster clip shows, and still finds what it left out', async () => {
    const film = new FakeFilm({ times: regular(1000), group: 250, room: 50 });
    const run = new BackwardRun(film, 1 / 30);
    let n = 998;
    for (; n > 500; n -= 4) {
      expect((await run.read(at(n), { step: -4 / 30 }))!.picture.timestamp).toBe(n / 30);
      await vi.advanceTimersByTimeAsync(1);
    }
    // 4 × 42 pictures in a passage; with 42 it would be over 4.
    expect(film.decoded / 500).toBeLessThan(3);
    expect((await run.read(at(n + 1), BACK))!.picture.timestamp).toBe((n + 1) / 30);
    run.close();
  });

  it('shows the first picture for the time before it, and nothing for a film without pictures', async () => {
    const run = new BackwardRun(new FakeFilm({ times: [0.5, 1, 1.5], group: 3, room: 9 }), 0.5);
    expect((await run.read(0.7, BACK))!.picture.timestamp).toBe(0.5);
    expect(await run.read(0.1, BACK)).toMatchObject({ picture: { timestamp: 0.5 }, exact: true });
    run.close();
    const empty = new BackwardRun(new FakeFilm({ times: [], group: 1, room: 9 }), 1);
    expect(await empty.read(1, BACK)).toBeNull();
  });

  /** Plays at 30 pictures a second, and tells which pictures were shown and how many were not in time. */
  async function play(film: FakeFilm, frames: number, from: number): Promise<{ shown: number[]; late: number }> {
    const run = new BackwardRun(film, 1 / 30);
    const read = async (n: number): Promise<number> => {
      let time: number | undefined;
      void run.read(at(n), { ...BACK, live: -1 }).then((found) => { time = found!.picture.timestamp; });
      while (time === undefined) await vi.advanceTimersByTimeAsync(1);
      return Math.round(time * 30);
    };
    await read(from);
    const start = performance.now();
    const shown: number[] = [];
    let late = 0;
    for (;;) {
      const n = Math.floor((performance.now() - start) * 0.03);
      if (n >= frames) break;
      const before = performance.now();
      const picture = await read(from - n);
      if (performance.now() - before > 40) late++;
      expect(picture).toBeLessThanOrEqual(from - n);
      if (picture !== shown.at(-1)) shown.push(picture);
      await vi.advanceTimersByTimeAsync(Math.max(1, 1000 / 30 - (performance.now() - before)));
    }
    run.close();
    return { shown, late };
  }

  it('plays without a gap when decoding is fast enough', async () => {
    const film = new FakeFilm({ times: regular(900), group: 250, room: 82, speed: 500 });
    const { shown, late } = await play(film, 700, 890);
    expect(late).toBe(0);
    expect(shown).toEqual(Array.from({ length: 700 }, (_, i) => 890 - i).filter((n) => shown.includes(n)));
    expect(shown.length).toBeGreaterThan(690);
  });

  it.each([[86, 43], [86, 51], [60, 30]])('goes on without a stop when it has room for %d pictures and then for %d', async (room, less) => {
    for (const when of [850, 800, 760, 700]) {
      const film = new FakeFilm({ times: regular(900), group: 250, room, speed: 500 });
      const run = new BackwardRun(film, 1 / 30);
      const read = async (n: number, pace: Pace): Promise<number> => {
        const before = performance.now();
        let time: number | undefined;
        void run.read(at(n), pace).then((found) => { time = found!.picture.timestamp; });
        while (time === undefined) await vi.advanceTimersByTimeAsync(1);
        expect(time).toBe(n / 30);
        return performance.now() - before;
      };
      // At rest first.
      await read(899, { ...BACK, live: 0 });
      await vi.advanceTimersByTimeAsync(500);
      for (let n = 898; n > 300; n--) {
        if (n === when) film.share(less);
        const wait = await read(n, { ...BACK, live: -1 });
        expect(wait, `picture ${n}, less room from ${when} on`).toBeLessThan(40);
        await vi.advanceTimersByTimeAsync(33 - wait);
      }
      run.close();
      await vi.advanceTimersByTimeAsync(1000);
      expect(film.held).toBe(0);
    }
  });

  it('shows the right pictures again after a jump over a few that were shown already', async () => {
    const film = new FakeFilm({ times: regular(600), group: 250, room: 60 });
    const run = new BackwardRun(film, 1 / 30);
    const live = { ...BACK, live: -1 };
    for (const [from, to] of [[590, 560], [575, 540], [541, 380], [420, 300]] as const) {
      for (let n = from; n > to; n--) {
        expect((await run.read(at(n), live))!.picture.timestamp).toBe(n / 30);
        await vi.advanceTimersByTimeAsync(1);
      }
    }
    run.close();
    await vi.advanceTimersByTimeAsync(1);
    expect(film.held).toBe(0);
  });

  it('has the last few pictures at hand for a step back', async () => {
    const film = new FakeFilm({ times: regular(600), group: 250, room: 80 });
    const run = new BackwardRun(film, 1 / 30);
    for (let n = 590; n > 570; n--) await run.read(at(n), { ...BACK, live: -1 });
    await vi.advanceTimersByTimeAsync(10);
    const { decoded } = film;
    for (const n of [572, 573, 575, 578]) {
      expect(run.has(at(n))).toBe(true);
      expect((await run.read(at(n), { step: 0, live: 0 }))!.picture.timestamp).toBe(n / 30);
    }
    expect(run.has(at(590))).toBe(false);
    expect(film.decoded).toBe(decoded);
    run.close();
  });

  it('leaves pictures out at an even pace when decoding cannot keep up with playback', async () => {
    const film = new FakeFilm({ times: regular(1200), group: 300, room: 20, speed: 200 });
    const { shown, late } = await play(film, 1000, 1190);
    expect(film.most).toBeLessThanOrEqual(24);
    expect(late).toBeLessThan(10);
    const gaps = shown.slice(1).map((n, i) => shown[i]! - n);
    expect(Math.max(...gaps.slice(shown.length / 4))).toBeLessThanOrEqual(18);
    expect(shown.length).toBeGreaterThan(150);
  });

  it('gives what was decoded before a failure, and reports it only beyond that', async () => {
    const film = new FakeFilm({ times: regular(200), group: 100, room: 60, failsAt: 5.5 });
    const run = new BackwardRun(film, 1 / 30);
    await expect(run.read(at(180), BACK)).rejects.toThrow('damaged');
    run.close();
    const lower = new BackwardRun(film, 1 / 30);
    expect((await lower.read(at(150), BACK))!.picture.timestamp).toBe(5);
    lower.close();
    await vi.advanceTimersByTimeAsync(1);
    expect(film.held).toBe(0);
  });

  it('settles for a picture on the way once there is a hurry, and ends when it is closed', async () => {
    const film = new FakeFilm({ times: regular(300), group: 300, room: 40, speed: 100 });
    const run = new BackwardRun(film, 1 / 30);
    const hurry = new AbortController();
    const read = run.read(at(290), BACK, hurry.signal);
    await vi.advanceTimersByTimeAsync(2700);
    hurry.abort();
    expect(await read).toMatchObject({ exact: false });
    const other = run.read(at(100), BACK);
    run.close();
    expect(await other).toBeNull();
    await vi.advanceTimersByTimeAsync(5000);
    expect(film.held).toBe(0);
  });
});
