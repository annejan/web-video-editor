import { stretcherFor } from './cache';
import type { StretchJob, StretchReply } from './protocol';

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<StretchJob>) => void) | null;
  postMessage(message: StretchReply, transfer: Transferable[]): void;
};

scope.onmessage = ({ data: { rate, speed, block, source } }) => {
  try {
    const work = stretcherFor(rate, speed).render(block, source);
    let step = work.next();
    while (!step.done) step = work.next();
    scope.postMessage({ samples: step.value }, step.value.map((s) => s.buffer));
  } catch (error) {
    scope.postMessage({ error: String(error) }, []);
  }
};

scope.postMessage('ready', []);
