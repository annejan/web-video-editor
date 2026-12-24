/**
 * Room on the disk that stays free while a worker writes a large file. Without it such a file may take the very last of
 * the disk. The next record that then does not fit in IndexedDB makes Chrome delete everything that the site has stored.
 */

/** TypeScript describes it for workers only, and this project is compiled for pages. */
interface SyncFile {
  write(data: Uint8Array, options: { at: number }): number;
  truncate(size: number): void;
  close(): void;
}

export interface SpareRoom {
  /** Call after writing. Whether hardly anything is left besides this room, so that the writer has to stop. */
  isLast(): boolean;
  /** Gives the room back. */
  release(): Promise<void>;
}

const FOLDER = 'spare';
const MEGABYTE = 1024 * 1024;
/** Tried from the first to the last. A project with its look-up tables can take several megabytes. */
const SIZES = [16, 8, 4, 2, 1];
/** Milliseconds between looks. Whoever writes fast finds out soon enough. */
const LOOK_EVERY = 100;

/** Noise: some file systems store a file of zeros in no room at all. */
function filling(): Uint8Array {
  const data = new Uint8Array(MEGABYTE);
  // It gives no more than this at once.
  for (let at = 0; at < data.length; at += 65_536) crypto.getRandomValues(data.subarray(at, at + 65_536));
  return data;
}

/** Writes megabytes `from` to `to`. False when they do not fit. */
function fill(file: SyncFile, from: number, to: number, data: Uint8Array): boolean {
  try {
    for (let i = from; i < to; i++) if (file.write(data, { at: i * MEGABYTE }) < MEGABYTE) return false;
    return true;
  } catch {
    return false;
  }
}

export const NO_SPARE_ROOM: SpareRoom = { isLast: () => false, release: () => Promise.resolve() };

/**
 * Takes the room, or less where there is little. Only a worker can call this. It never fails: where it cannot be done,
 * the file is written without it.
 */
export async function holdSpareRoom(): Promise<SpareRoom> {
  try {
    await sweepSpareRoom();
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(FOLDER, { create: true });
    const name = crypto.randomUUID();
    const handle = await folder.getFileHandle(name, { create: true });
    const file = await (handle as unknown as { createSyncAccessHandle(): Promise<SyncFile> }).createSyncAccessHandle();
    const data = filling();
    const size = SIZES.find((megabytes) => {
      if (fill(file, 0, megabytes, data)) return true;
      file.truncate(0);
      return false;
    }) ?? 0;
    let held = true;
    let looked = -Infinity;
    return {
      isLast() {
        if (!held || size === 0 || performance.now() - looked < LOOK_EVERY) return false;
        const fits = fill(file, size, size + 1, data);
        file.truncate(size * MEGABYTE);
        looked = performance.now();
        return !fits;
      },
      async release() {
        if (!held) return;
        held = false;
        file.truncate(0);
        file.close();
        await folder.removeEntry(name).catch(() => undefined);
      },
    };
  } catch {
    return NO_SPARE_ROOM;
  }
}

/** Deletes what a page left behind that was closed. What is in use cannot be deleted. */
export async function sweepSpareRoom(): Promise<void> {
  try {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(FOLDER);
    const names: string[] = [];
    for await (const name of folder.keys()) names.push(name);
    await Promise.all(names.map((name) => folder.removeEntry(name).catch(() => undefined)));
  } catch {
    // There is none.
  }
}
