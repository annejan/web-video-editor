import { isPriorityClaimed } from '../core/priority';
import type { Asset, Id } from '../core/types';
import { isDecodingBusy } from '../media/decoder-pool';
import { formatBytes } from '../media/errors';
import { media } from '../media';
import { takeProxy } from '../media/proxies';
import { deleteProxy } from '../media/proxy-files';
import type { ProxyOrder, ProxyReply, Refusal, Weight } from './protocol';
import { expectedBytes } from './size';

/** Milliseconds between looks at whether the user needs the computer, and for how long it has to be quiet. */
const LOOK_EVERY = 100;
const QUIET = 1000;
/** Milliseconds that the worker has to try a file, and to stop. A decoder that hangs would hold up everything after it. */
const WEIGHING_TIMEOUT = 15_000;
const CANCEL_TIMEOUT = 3000;
/** Free storage that is wanted, as a multiple of what a proxy is expected to take. */
const SPARE = 1.5;

export interface ProxyJob {
  readonly asset: Asset;
  /**
   * `queued`: others come first. `waiting`: another tab is making one. `paused`: the project plays, records or is being
   * exported, or somebody is searching for a picture.
   */
  readonly state: 'queued' | 'waiting' | 'making' | 'paused';
  /** 0..1 */
  readonly share: number;
}

export type ProxyOutcome =
  | { type: 'made' }
  | { type: 'cancelled' }
  /** A sentence for the user. */
  | { type: 'failed'; message: string };

const REASONS: Record<Exclude<Refusal, 'full'>, string> = {
  codec: 'This browser has no encoder for video (H.264, VP8 or VP9) that a proxy could be made with.',
  undecodable: 'This browser cannot decode its picture.',
  transparent: 'A proxy would lose the transparency of this video, so the preview keeps using the original.',
  'size-changes': 'The size of its picture changes along the way, which a proxy cannot follow.',
  damaged: 'Part of its picture is damaged, so the proxy would not show the same as the original.',
  unreadable: 'The file can no longer be read. It may have been moved, changed or deleted.',
};

/** Bytes that the proxies of these assets will take together, about. */
export const expectedSize = (assets: readonly Asset[]): number => 
  assets.reduce((sum, { video, duration }) => sum + (video ? expectedBytes(video, video.fps, duration) : 0), 0);

/** Whether a proxy can be made of this asset at all, as far as can be told without trying. */
export const canHaveProxy = (asset: Asset): boolean => asset.kind === 'video' && asset.video?.decodable === true;

/** Makes proxies one after the other in a worker, and holds back while the user needs the computer. */
class ProxyMaker {
  private list: readonly ProxyJob[] = [];
  private readonly listeners = new Set<() => void>();
  private worker: Worker | null = null;
  private busy = false;
  private paused = false;
  /** The job under way is no longer wanted. */
  private cancelled = false;
  /** Ends the order that the worker is carrying out, whether it answers or not. */
  private giveUp: ((reply: ProxyReply) => void) | null = null;
  private readonly files: { file: File; resolve(weight: Weight | null): void }[] = [];
  /** Hears how each job ended. */
  onEnd: (asset: Asset, outcome: ProxyOutcome, left: number) => void = () => {};

  jobs = (): readonly ProxyJob[] => this.list;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  /** Skips what has a proxy already, or is about to get one. */
  make(assets: readonly Asset[]): void {
    const fresh = assets.filter((asset) =>
      canHaveProxy(asset) && !media.proxy(asset.id) && !this.list.some((job) => job.asset.id === asset.id));
    if (fresh.length === 0) return;
    this.set([...this.list, ...fresh.map((asset): ProxyJob => ({ asset, state: 'queued', share: 0 }))]);
    void this.work();
  }

  /** Without ids: all of them. */
  cancel(assetIds: readonly Id[] = this.list.map((job) => job.asset.id)): void {
    const [current] = this.list;
    const isCurrent = current !== undefined && this.busy && current.state !== 'queued';
    // The one under way leaves the list when the worker has cleaned up.
    this.set(this.list.filter((job) => !assetIds.includes(job.asset.id) || (isCurrent && job === current)));
    if (!isCurrent || !assetIds.includes(current.asset.id)) return;
    this.cancelled = true;
    this.send({ type: 'cancel' });
    this.endIn(CANCEL_TIMEOUT, { type: 'cancelled' });
  }

  /** How heavy a file is for this computer; null if that cannot be told. Waits for proxies that are being made. */
  weigh(file: File): Promise<Weight | null> {
    return new Promise((resolve) => {
      this.files.push({ file, resolve });
      void this.work();
    });
  }

  private async work(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    for (;;) {
      const heavy = this.files.shift();
      if (heavy) {
        await quiet();
        const answer = this.ask({ type: 'weigh', file: heavy.file }).catch(() => null);
        this.endIn(WEIGHING_TIMEOUT, { type: 'weighed', weight: null });
        const reply = await answer;
        heavy.resolve(reply?.type === 'weighed' ? reply.weight : null);
        continue;
      }
      const job = this.list[0];
      if (!job) break;
      this.cancelled = false;
      this.update({ state: 'waiting' });
      const outcome = await this.run(job.asset).catch((error: unknown): ProxyOutcome => (
        { type: 'failed', message: error instanceof Error ? error.message : String(error) }));
      this.set(this.list.slice(1));
      this.onEnd(job.asset, outcome, this.list.length);
    }
    this.worker?.terminate();
    this.worker = null;
    this.busy = false;
  }

  private async run(asset: Asset): Promise<ProxyOutcome> {
    const file = await media.file(asset.id);
    if (!file) return { type: 'failed', message: 'The file is not there.' };
    if (!(await hasRoomFor(asset))) return { type: 'failed', message: noRoom(asset) };
    // From here on the worker is told.
    if (this.cancelled) return { type: 'cancelled' };
    const stopWatching = this.watch();
    try {
      const reply = await this.ask({ type: 'make', assetId: asset.id, file });
      if (reply.type === 'made') {
        if (await takeProxy(asset.id)) return { type: 'made' };
        return { type: 'failed', message: 'The file was replaced in the meantime.' };
      }
      if (reply.type === 'cancelled') {
        // The worker cleans up by itself, unless it had to be ended.
        if (!this.worker) await deleteProxy(asset.id);
        return { type: 'cancelled' };
      }
      if (reply.type === 'refused') return { type: 'failed', message: reply.reason === 'full' ? noRoom(asset) : REASONS[reply.reason] };
      return { type: 'failed', message: reply.type === 'failed' ? reply.message : 'The worker gave no answer.' };
    } finally {
      stopWatching();
    }
  }

  /** Sends an order and waits for the answer that ends it. */
  private ask(order: Extract<ProxyOrder, { type: 'make' | 'weigh' }>): Promise<ProxyReply> {
    return new Promise((resolve, reject) => {
      const worker = this.worker ??= new Worker(new URL('./proxy.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<ProxyReply>) => {
        if (data.type === 'started') this.update({ state: this.paused ? 'paused' : 'making' });
        else if (data.type === 'progress') this.update({ share: Math.min(1, Math.max(0, data.seconds / (this.list[0]?.asset.duration || 1))) });
        else end(data);
      };
      const end = (reply: ProxyReply): void => {
        this.giveUp = null;
        resolve(reply);
      };
      this.giveUp = (reply) => {
        worker.terminate();
        this.worker = null;
        end(reply);
      };
      worker.onerror = (event) => {
        event.preventDefault();
        worker.terminate();
        this.worker = null;
        this.giveUp = null;
        reject(new Error(event.message || 'A part of the editor could not be loaded. Load the page again.'));
      };
      this.send(order);
    });
  }

  private endIn(ms: number, reply: ProxyReply): void {
    const { giveUp } = this;
    setTimeout(() => { if (giveUp && this.giveUp === giveUp) giveUp(reply); }, ms);
  }

  private send(order: ProxyOrder): void {
    this.worker?.postMessage(order);
  }

  /** Pauses the worker while the user needs the computer. */
  private watch(): () => void {
    let lastBusy = -Infinity;
    const look = async (): Promise<void> => {
      const now = performance.now();
      if (isDecodingBusy() || (await isPriorityClaimed())) lastBusy = now;
      const wanted = now - lastBusy < QUIET;
      if (timer !== null && wanted !== this.paused) this.pause(wanted);
    };
    let timer: ReturnType<typeof setInterval> | null = setInterval(() => void look(), LOOK_EVERY);
    void look();
    return () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
      if (this.paused) this.pause(false);
    };
  }

  private pause(paused: boolean): void {
    this.paused = paused;
    this.send({ type: 'pause', paused });
    const state = this.list[0]?.state;
    if (state === 'making' || state === 'paused') this.update({ state: paused ? 'paused' : 'making' });
  }

  /** Changes the job under way. */
  private update(patch: Partial<Pick<ProxyJob, 'state' | 'share'>>): void {
    const [job, ...others] = this.list;
    if (job) this.set([{ ...job, ...patch }, ...others]);
  }

  private set(list: readonly ProxyJob[]): void {
    this.list = list;
    for (const fn of [...this.listeners]) fn();
  }
}

export const proxies = new ProxyMaker();

/** Resolves when the user has not needed the computer for a moment. */
async function quiet(): Promise<void> {
  for (let calm = 0; calm < QUIET; calm += LOOK_EVERY) {
    await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY));
    if (isDecodingBusy() || (await isPriorityClaimed())) calm = 0;
  }
}

const noRoom = (asset: Asset): string =>
  `There is not enough browser storage free: it takes about ${formatBytes(expectedSize([asset]))}. Free some disk space, or remove other proxies.`;

async function hasRoomFor(asset: Asset): Promise<boolean> {
  const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
  return estimate?.quota === undefined || expectedSize([asset]) * SPARE < estimate.quota - (estimate.usage ?? 0);
}
