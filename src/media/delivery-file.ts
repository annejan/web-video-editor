import { MediaError } from './errors';
import type { FileOrder, FileReply } from './delivery-protocol';

/** A file in the browser's own file system that is written from the start to the end. */
export interface NewFile {
  write(data: Uint8Array<ArrayBuffer>): Promise<void>;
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
    console.warn('The file cannot be written in its place.', error);
  }
  const handle = await folder.getFileHandle(name, { create: true });
  if (typeof handle.createWritable !== 'function') throw new MediaError('This browser does not let the page store files.');
  const writable = await handle.createWritable();
  let failed = false;
  return {
    async write(data) {
      await writable.write(data).catch((error: unknown) => {
        failed = true;
        throw error;
      });
    },
    // After an error it is closed already.
    close: async () => { if (!failed) await writable.close(); },
  };
}

async function inPlace(folder: string, name: string): Promise<NewFile> {
  const worker = new Worker(new URL('./delivery.worker.ts', import.meta.url), { type: 'module' });
  const ask = (order: FileOrder): Promise<void> => new Promise((resolve, reject) => {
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
  const close = async (): Promise<void> => {
    try {
      await ask({ type: 'close' });
    } finally {
      worker.terminate();
    }
  };
  try {
    await ask({ type: 'open', folder, name });
  } catch (error) {
    worker.terminate();
    throw error;
  }
  return { write: (data) => ask({ type: 'write', data }), close };
}
