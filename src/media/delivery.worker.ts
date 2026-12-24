/** Writes one file into the browser's own file system, in its place. Only a worker can do that. */
import type { FileOrder, FileReply } from './delivery-protocol';

/** TypeScript describes these for workers only, and this project is compiled for pages. */
interface SyncFile {
  write(data: Uint8Array, options: { at: number }): number;
  truncate(size: number): void;
  flush(): void;
  close(): void;
}

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<FileOrder>) => void) | null;
  postMessage(message: FileReply): void;
};

let file: SyncFile | null = null;
let size = 0;

async function open(folder: string, name: string): Promise<void> {
  const root = await navigator.storage.getDirectory();
  const handle = await (await root.getDirectoryHandle(folder)).getFileHandle(name, { create: true });
  file = await (handle as unknown as { createSyncAccessHandle(): Promise<SyncFile> }).createSyncAccessHandle();
  // Something may be left of an earlier attempt.
  file.truncate(0);
}

function write(data: Uint8Array): void {
  // A disk that is full may take a part of it only, without an error.
  if (file!.write(data, { at: size }) < data.length) throw new DOMException('The storage is full.', 'QuotaExceededError');
  size += data.length;
}

function close(): void {
  try {
    // The record that the copy is complete must not reach the disk before the copy does.
    file?.flush();
  } finally {
    file?.close();
    file = null;
  }
}

scope.onmessage = async ({ data: order }) => {
  try {
    if (order.type === 'open') await open(order.folder, order.name);
    else if (order.type === 'write') write(order.data);
    else close();
    scope.postMessage({ type: 'done' });
  } catch (error) {
    const { name, message } = error instanceof Error ? error : new Error(String(error));
    scope.postMessage({ type: 'failed', full: name === 'QuotaExceededError', message });
  }
};
