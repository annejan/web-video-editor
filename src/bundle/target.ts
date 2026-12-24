import { cleanerFor, removeOldExports, removeOwnExports, temporaryFile } from '../export/output-file';
import { hasRoom } from '../media';
import type { Sink } from './zip-writer';

/** Without files the archive is kept in memory, and more than this could bring the page down. */
const MOST_IN_MEMORY = 1_000_000_000;

/** Where an archive is written. There is nothing to be seen of it before `finish`. */
export interface Target extends Sink {
  /** Whether there is room for so many bytes, as far as that can be known. */
  fits(bytes: number): Promise<boolean>;
  /** The finished archive, or null when it went straight to the file that the user chose. */
  finish(name: string): Promise<File | null>;
  discard(): Promise<void>;
}

const TYPE = 'application/zip';

/** As an export does: the file the user chose, else a temporary one in the browser's storage, else memory. */
export async function openTarget(chosen: FileSystemFileHandle | null): Promise<Target> {
  if (chosen) return toHandle(chosen, async () => true, await cleanerFor(chosen), null);
  await removeOwnExports();
  await removeOldExports();
  const temporary = await temporaryFile();
  if (temporary) {
    try {
      return await toHandle(temporary.handle, hasRoom, temporary.remove, temporary.keep);
    } catch {
      await temporary.remove();
    }
  }
  return inMemory();
}

/** The browser writes to a file beside it and puts that in its place at the end, so a crash leaves no half archive. */
async function toHandle(
  handle: FileSystemFileHandle, fits: Target['fits'], clean: () => Promise<void>, keep: (() => void) | null,
): Promise<Target> {
  const writable = await handle.createWritable();
  return {
    fits,
    write: (position, data) => writable.write({ type: 'write', position, data }),
    async finish(name) {
      await writable.close();
      if (!keep) return null;
      keep();
      return new File([await handle.getFile()], name, { type: TYPE });
    },
    async discard() {
      await writable.abort().catch(() => {});
      await clean().catch(() => {});
    },
  };
}

function inMemory(): Target {
  // What is written twice, the headers, has the same size both times.
  const parts = new Map<number, Uint8Array<ArrayBuffer>>();
  return {
    fits: async (bytes) => bytes <= MOST_IN_MEMORY,
    async write(position, data) {
      parts.set(position, data);
    },
    finish: async (name) => new File([...parts.values()], name, { type: TYPE }),
    async discard() {
      parts.clear();
    },
  };
}
