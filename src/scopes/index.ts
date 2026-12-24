import { endWorker, keepWorker } from '../core/keep-worker';
import type { PictureSample } from '../core/contracts';
import { type Measurement, runScopeJob, type ScopeSizes } from './job';

export { type Measurement, type ScopeKind, SCOPES, type ScopeSizes, type Trace } from './job';
export { chromaOf, LEVELS, type Range } from './measure';

/**
 * Measures pictures in a worker, one at a time. Of the pictures that arrive in the meantime only the newest is kept, so
 * it never falls behind and always ends on the last one.
 */
export class Measurer {
  /** Null where a worker cannot be loaded, for example because the site was updated after the page was opened. */
  private worker: Worker | null = null;
  private busy = false;
  private next: PictureSample | null = null;
  private last: PictureSample | null = null;
  private disposed = false;

  private sizes: ScopeSizes = {};

  constructor(private readonly onResult: (result: Measurement) => void) {
    if (typeof Worker === 'undefined') return;
    const worker = keepWorker(new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
    this.worker = worker;
    worker.onmessage = ({ data }: MessageEvent<Measurement>) => this.finish(data);
    worker.onerror = (event) => {
      event.preventDefault();
      endWorker(worker);
      this.worker = null;
      this.busy = false;
      this.next ??= this.last;
      this.work();
    };
  }

  /** Which scopes are shown and how large. */
  show(sizes: ScopeSizes): void {
    this.sizes = sizes;
    this.next ??= this.last;
    this.work();
  }

  measure(sample: PictureSample): void {
    this.next = sample;
    this.work();
  }

  dispose(): void {
    this.disposed = true;
    if (this.worker) endWorker(this.worker);
  }

  private work(): void {
    const sample = this.next;
    if (this.busy || this.disposed || !sample) return;
    this.busy = true;
    this.next = null;
    this.last = sample;
    // Not transferred: another choice of scopes needs the same picture again.
    if (this.worker) this.worker.postMessage({ sample, sizes: this.sizes });
    else setTimeout(() => this.finish(runScopeJob({ sample, sizes: this.sizes })));
  }

  private finish(result: Measurement): void {
    this.busy = false;
    if (this.disposed) return;
    this.onResult(result);
    this.work();
  }
}
