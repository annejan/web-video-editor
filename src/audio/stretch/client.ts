import { endWorker, keepWorker } from '../../core/keep-worker';
import { yieldToPage } from '../../core/yield-to-page';
import { stretcherFor } from './cache';
import type { StretchJob, StretchReply } from './protocol';

/** Milliseconds of work in the page, where there is no worker, before it gets a turn. */
const WORK_SLICE = 8;

interface Task {
  job: StretchJob;
  signal: AbortSignal;
  resolve(samples: Float32Array<ArrayBuffer>[]): void;
  reject(error: unknown): void;
}

const waiting: Task[] = [];
let busy = false;
let starting: Promise<Worker | null> | null = null;

/** Null where the worker cannot be loaded, for example because the site was updated after the page was opened. */
function startWorker(): Promise<Worker | null> {
  return new Promise((resolve) => {
    if (typeof Worker === 'undefined') return resolve(null);
    const worker = keepWorker(new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
    worker.onmessage = () => resolve(worker);
    worker.onerror = (event) => {
      event.preventDefault();
      endWorker(worker);
      resolve(null);
    };
  });
}

function inWorker(worker: Worker, job: StretchJob): Promise<Float32Array<ArrayBuffer>[]> {
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<StretchReply>) => {
      if (data === 'ready') return;
      if ('error' in data) reject(new Error(data.error));
      else resolve(data.samples);
    };
    worker.onerror = (event) => {
      starting = null;
      endWorker(worker);
      reject(new Error(event.message));
    };
    worker.postMessage(job, job.source.map((s) => s.buffer));
  });
}

async function inPage({ rate, speed, block, source }: StretchJob): Promise<Float32Array<ArrayBuffer>[]> {
  const work = stretcherFor(rate, speed).render(block, source);
  let since = performance.now();
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
    if (performance.now() - since < WORK_SLICE) continue;
    await yieldToPage();
    since = performance.now();
  }
}

async function work(): Promise<void> {
  if (busy) return;
  busy = true;
  for (let task = waiting.shift(); task; task = waiting.shift()) {
    const { job, signal, resolve, reject } = task;
    try {
      signal.throwIfAborted();
      const worker = await (starting ??= startWorker());
      signal.throwIfAborted();
      resolve(await (worker ? inWorker(worker, job) : inPage(job)));
    } catch (error) {
      reject(error);
    }
  }
  busy = false;
}

/**
 * Computes one block without holding up the page. Blocks are done one after the other; one whose turn has not come
 * when `signal` is aborted is left out. The samples in the job are gone afterwards.
 */
export function stretchBlock(job: StretchJob, signal: AbortSignal): Promise<Float32Array<ArrayBuffer>[]> {
  return new Promise((resolve, reject) => {
    waiting.push({ job, signal, resolve, reject });
    void work();
  });
}
