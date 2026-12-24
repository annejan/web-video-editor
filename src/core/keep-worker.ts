/**
 * Every worker is started and ended through this. Firefox stops a worker without a word when nothing on the page refers
 * to it any more, also while it waits for the disk. What waits for its answer does not count: only the worker itself
 * refers to that. The answer then never comes.
 */
const running = new Set<Worker>();

export function keepWorker(worker: Worker): Worker {
  running.add(worker);
  return worker;
}

export function endWorker(worker: Worker): void {
  worker.terminate();
  running.delete(worker);
}
