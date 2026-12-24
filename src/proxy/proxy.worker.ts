/** Makes proxies away from the page, which can be used meanwhile. Only a worker can write into a file in place. */
import { isPriorityClaimed } from '../core/priority';
import { describeError, isQuotaError } from '../media/errors';
import { MAKING_LOCK } from '../media/proxy-files';
import { makeProxy, RefusedError } from './make';
import { LOOK_EVERY, type ProxyOrder, type ProxyReply, QUIET } from './protocol';
import { weigh } from './weigh';

/** TypeScript describes these for workers only, and this project is compiled for pages. */
const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<ProxyOrder>) => void) | null;
  postMessage(message: ProxyReply): void;
};

/** Milliseconds between reports. */
const REPORT_EVERY = 200;

let current = new AbortController();
let paused = false;
let wake: (() => void)[] = [];
/** When this worker last looked whether any tab has claimed priority. */
let looked = 0;

const abort = (): DOMException => new DOMException('The proxy was cancelled.', 'AbortError');

/**
 * Waits until no tab has claimed priority for a while. The page looks as well, and tells of pictures that are being searched,
 * but browsers let the timers of a page that was hidden for some minutes run only once a minute.
 */
async function giveWay(): Promise<void> {
  if (performance.now() - looked < LOOK_EVERY) return;
  looked = performance.now();
  if (!(await isPriorityClaimed())) return;
  for (let calm = 0; calm < QUIET && !current.signal.aborted; calm += LOOK_EVERY) {
    await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY));
    if (await isPriorityClaimed()) calm = 0;
  }
}

/** Resolves at once unless the work is paused. */
async function turn(): Promise<void> {
  await giveWay();
  while (paused && !current.signal.aborted) await new Promise<void>((resolve) => wake.push(resolve));
}

function rouse(): void {
  for (const resolve of wake.splice(0)) resolve();
}

async function make({ assetId, file }: Extract<ProxyOrder, { type: 'make' }>): Promise<void> {
  const { signal } = current;
  let reported = 0;
  // One at a time in all tabs together.
  await navigator.locks.request(MAKING_LOCK, { signal }, async () => {
    scope.postMessage({ type: 'started' });
    await makeProxy({
      assetId, file, signal, turn,
      onProgress(seconds) {
        if (performance.now() - reported < REPORT_EVERY) return;
        reported = performance.now();
        scope.postMessage({ type: 'progress', seconds });
      },
    });
  });
}

function replyTo(error: unknown): ProxyReply {
  if (current.signal.aborted) return { type: 'cancelled' };
  console.warn('No proxy was made.', error);
  if (isQuotaError(error)) return { type: 'refused', reason: 'full' };
  if (error instanceof RefusedError) return { type: 'refused', reason: error.reason };
  return { type: 'failed', message: describeError(error) };
}

async function carryOut(order: Extract<ProxyOrder, { type: 'make' | 'weigh' }>): Promise<ProxyReply> {
  current = new AbortController();
  try {
    if (order.type === 'weigh') return { type: 'weighed', weight: await weigh(order.file) };
    await make(order);
    return { type: 'made' };
  } catch (error) {
    return replyTo(error);
  }
}

scope.onmessage = ({ data }) => {
  if (data.type === 'pause') {
    paused = data.paused;
    rouse();
  } else if (data.type === 'cancel') {
    current.abort(abort());
    rouse();
  } else {
    void carryOut(data).then((reply) => scope.postMessage(reply));
  }
};
