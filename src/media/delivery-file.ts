import { endWorker, keepWorker } from '../core/keep-worker';
import { isQuotaError, MediaError } from './errors';
import type { FileOrder, FileReply } from './delivery-protocol';

/** A file in the browser's own file system that is being written. */
export interface NewFile {
  /** Without `at` it goes after everything that came before it. */
  write(data: Uint8Array<ArrayBuffer>, at?: number): Promise<void>;
  /** Makes it longer without writing, or shorter. */
  resize(size: number): Promise<void>;
  /** All of it is on the disk after this. Also call it when something went wrong: an open file cannot be deleted. */
  close(): Promise<void>;
}

/**
 * Opens a file for writing, in place where the browser can do that. Chrome answers a full disk in two ways. What a page
 * writes goes through the browser, which then deletes everything that the site has stored, projects and recordings too.
 * What a worker writes in place just fails, and there is even some room left by then.
 */
export async function createFile(folder: FileSystemDirectoryHandle, name: string): Promise<NewFile> {
  try {
    return await inPlace(folder.name, name);
  } catch (error) {
    // The other way would be the dangerous one now.
    if (isQuotaError(error)) throw error;
    console.warn('The file cannot be written in its place.', error);
  }
  const handle = await folder.getFileHandle(name, { create: true });
  if (typeof handle.createWritable !== 'function') throw new MediaError('This browser does not let the page store files.');
  const writable = await handle.createWritable();
  let failed = false;
  let size = 0;
  const order = (params: WriteParams): Promise<void> => writable.write(params).catch((error: unknown) => {
    failed = true;
    throw error;
  });
  return {
    write(data, at = size) {
      size = Math.max(size, at + data.length);
      return order({ type: 'write', position: at, data });
    },
    resize: (to) => order({ type: 'truncate', size: to }),
    // After an error it is closed already.
    close: async () => { if (!failed) await writable.close(); },
  };
}

async function inPlace(folder: string, name: string): Promise<NewFile> {
  const worker = keepWorker(new Worker(new URL('./delivery.worker.ts', import.meta.url), { type: 'module' }));
  let gone = false;
  const send = (order: FileOrder): Promise<void> => new Promise((resolve, reject) => {
    if (gone) {
      reject(new Error('The file is closed.'));
      return;
    }
    worker.onmessage = ({ data }: MessageEvent<FileReply>) => {
      if (data.type === 'done') resolve();
      else reject(new DOMException(data.message, data.full ? 'QuotaExceededError' : 'UnknownError'));
    };
    worker.onerror = (event) => {
      event.preventDefault();
      reject(new Error(event.message || 'The worker did not start.'));
    };
    worker.postMessage(order);
  });
  // One after the other: whoever gives up closes the file while something may still be on its way.
  let last: Promise<unknown> = Promise.resolve();
  const ask = (order: FileOrder): Promise<void> => {
    const answer = last.then(() => send(order));
    last = answer.catch(() => {});
    return answer;
  };
  const end = (): void => {
    gone = true;
    endWorker(worker);
  };
  const close = async (): Promise<void> => {
    try {
      await ask({ type: 'close' });
    } finally {
      end();
    }
  };
  try {
    await ask({ type: 'open', folder, name });
  } catch (error) {
    end();
    throw error;
  }
  let size = 0;
  return {
    write(data, at = size) {
      size = Math.max(size, at + data.length);
      return ask({ type: 'write', data, at });
    },
    resize: (to) => ask({ type: 'resize', size: to }),
    close,
  };
}
