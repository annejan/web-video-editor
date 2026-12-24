import { BufferTarget, StreamTarget, type StreamTargetChunk, type Target } from 'mediabunny';
import { createFile } from '../media/delivery-file';

const FOLDER = 'export';
/** Bytes gathered before they are written; the muxer itself writes many tiny pieces. */
const CHUNK_SIZE = 4 * 1024 * 1024;

export interface OutputFile {
  target: Target;
  /** True when the whole file is kept in memory. */
  inMemory: boolean;
  /** After the output was finalised. */
  finish(name: string, type: string): Promise<{ file: File | null; bytes: number }>;
  /** Drops what was written. Call `abandon` before cancelling the output, or that would save the partial file. */
  abandon(): void;
  discard(): Promise<void>;
}

const lockName = (file: string) => `vidr-export:${file}`;
/** Finished exports of this page. They stay until its next export, because the user may still be saving them. */
const finished = new Map<string, () => void>();

/** Marks a temporary file as in use, so that other tabs leave it alone. Lasts until released or the page closes. */
function hold(file: string): Promise<() => void> {
  if (!navigator.locks) return Promise.resolve(() => {});
  return new Promise((resolve) => {
    navigator.locks.request(lockName(file), () => new Promise<void>((release) => resolve(release)))
      .catch(() => resolve(() => {}));
  });
}

async function exportFolder(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(FOLDER, { create: true });
  } catch {
    // No origin-private file system: an old browser or a private window.
    return null;
  }
}

/** Deletes the finished exports of this page. Runs at the start of every export. */
export async function removeOwnExports(): Promise<void> {
  if (finished.size === 0) return;
  const folder = await exportFolder();
  for (const [name, release] of finished) {
    finished.delete(name);
    await folder?.removeEntry(name).catch(() => {});
    release();
  }
}

/**
 * Deletes what earlier pages left behind. Files that this page or another tab still holds stay: the user may be
 * about to save them.
 */
export async function removeOldExports(): Promise<void> {
  const folder = await exportFolder();
  if (!folder) return;
  const names: string[] = [];
  try {
    for await (const name of folder.keys()) names.push(name);
  } catch {
    return;
  }
  await Promise.all(names.map(async (name) => {
    if (finished.has(name)) return;
    const remove = () => folder.removeEntry(name).catch(() => {});
    if (!navigator.locks) return remove();
    await navigator.locks.request(lockName(name), { ifAvailable: true }, (lock) => (lock ? remove() : undefined));
  }));
}

/** Writes to the file that the user chose, or to a temporary one. */
export interface FileWriter {
  write(position: number, data: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): Promise<void>;
  /** Without saving anything in a file that the user chose; a temporary one has to be removed after it. */
  abort(): Promise<void>;
}

/** The browser writes to a file beside the chosen one and puts that in its place at the end, so a crash leaves no half file. */
export async function writeToChosen(handle: FileSystemFileHandle): Promise<FileWriter> {
  const writable = await handle.createWritable();
  return {
    write: (position, data) => writable.write({ type: 'write', position, data }),
    close: () => writable.close(),
    abort: () => writable.abort(),
  };
}

async function toHandle(
  handle: FileSystemFileHandle, writer: FileWriter, removeFile: () => Promise<void>, onFinished: (() => void) | null,
): Promise<OutputFile> {
  let bytes = 0;
  let abandoned = false;
  const stream = new WritableStream<StreamTargetChunk>({
    async write(chunk) {
      await writer.write(chunk.position, chunk.data);
      bytes = Math.max(bytes, chunk.position + chunk.data.byteLength);
    },
    // The muxer closes its target also when it is cancelled, and closing is what makes the file appear.
    close: () => (abandoned ? writer.abort() : writer.close()),
    abort: () => writer.abort(),
  });
  return {
    target: new StreamTarget(stream, { chunked: true, chunkSize: CHUNK_SIZE }),
    inMemory: false,
    async finish(name, type) {
      if (!onFinished) return { file: null, bytes };
      onFinished();
      const stored = await handle.getFile();
      return { file: new File([stored], name, { type }), bytes: stored.size };
    },
    abandon() {
      abandoned = true;
    },
    async discard() {
      await writer.abort().catch(() => {});
      await removeFile().catch(() => {});
    },
  };
}

/**
 * Call before writing to a file that the user chose; the answer is for when that failed. The save dialog creates an empty
 * file, which then has to go, but never one that held something.
 */
export async function cleanerFor(chosen: FileSystemFileHandle): Promise<() => Promise<void>> {
  const wasEmpty = await chosen.getFile().then((f) => f.size === 0, () => false);
  return async () => {
    if (wasEmpty) await (chosen as FileSystemFileHandle & { remove?(): Promise<void> }).remove?.();
  };
}

export interface TemporaryFile {
  handle: FileSystemFileHandle;
  writer: FileWriter;
  /** It is finished: it stays until the next one of this page, because the user may still be saving it. */
  keep(): void;
  remove(): Promise<void>;
}

/** A file in the browser's own storage, for browsers that cannot write to a file the user chooses. */
export async function temporaryFile(): Promise<TemporaryFile | null> {
  const folder = await exportFolder();
  if (!folder) return null;
  const name = crypto.randomUUID();
  const release = await hold(name);
  const remove = async () => {
    await folder.removeEntry(name).catch(() => {});
    release();
  };
  try {
    const file = await createFile(folder, name);
    const writer: FileWriter = {
      write: (position, data) => file.write(data, position),
      close: () => file.close(),
      abort: () => file.close(),
    };
    return { handle: await folder.getFileHandle(name), writer, keep: () => finished.set(name, release), remove };
  } catch {
    await remove();
    return null;
  }
}

/** Where the export goes: the file the user chose, else a temporary file, else memory. */
export async function openOutputFile(chosen: FileSystemFileHandle | null): Promise<OutputFile> {
  if (chosen) return toHandle(chosen, await writeToChosen(chosen), await cleanerFor(chosen), null);
  const temporary = await temporaryFile();
  if (temporary) return toHandle(temporary.handle, temporary.writer, temporary.remove, temporary.keep);
  // Not every browser can write such a file; memory always works.
  const target = new BufferTarget();
  return {
    target,
    inMemory: true,
    async finish(name, type) {
      const buffer = target.buffer!;
      return { file: new File([buffer], name, { type }), bytes: buffer.byteLength };
    },
    abandon() {},
    async discard() {},
  };
}
