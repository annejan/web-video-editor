/**
 * mediabunny starts its workers (used for videos with transparency, among others) from blob: URLs, which the
 * site's Content-Security-Policy forbids. It accepts the address of its standalone worker file instead.
 * Import this module before anything that uses mediabunny. The path is relative because the package does not
 * export the file.
 */
import workerUrl from '../../node_modules/mediabunny/dist/bundles/mediabunny.worker.js?url';

(globalThis as Record<symbol, unknown>)[Symbol.for('mediabunny:workerUrl')] = new URL(workerUrl, import.meta.url).href;
