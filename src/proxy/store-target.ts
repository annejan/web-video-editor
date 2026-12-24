import { StreamTarget, type StreamTargetChunk } from 'mediabunny';
import { isQuotaError } from '../media/errors';
import { NO_SPARE_ROOM, type SpareRoom } from '../media/spare-room';

/** TypeScript describes it for workers only, and this project is compiled for pages. */
interface SyncFile {
  write(data: Uint8Array, options: { at: number }): number;
  truncate(size: number): void;
  getSize(): number;
  flush(): void;
  close(): void;
}

/** Bytes gathered before they are written; the muxer itself writes many tiny pieces. */
const CHUNK_SIZE = 2 * 1024 * 1024;

/** A file in the browser's own file system that is written in place, which only a worker can do. */
export class StoreTarget {
  readonly target: StreamTarget;
  /** Something did not fit any more. */
  isFull = false;

  private constructor(private readonly file: SyncFile, private readonly spare: SpareRoom) {
    this.target = new StreamTarget(new WritableStream<StreamTargetChunk>({
      write: ({ data, position }) => this.write(data, position),
    }), { chunked: true, chunkSize: CHUNK_SIZE });
  }

  static async open(folder: FileSystemDirectoryHandle, name: string, spare = NO_SPARE_ROOM): Promise<StoreTarget> {
    const handle = await folder.getFileHandle(name, { create: true });
    const file = await (handle as unknown as { createSyncAccessHandle(): Promise<SyncFile> }).createSyncAccessHandle();
    file.truncate(0);
    return new StoreTarget(file, spare);
  }

  /** Puts everything on the disk for good, and tells how many bytes that are. */
  finish(): number {
    this.file.flush();
    return this.file.getSize();
  }

  close(): void {
    this.file.close();
  }

  write(data: Uint8Array, at: number): void {
    try {
      // A disk that is full may take a part of it only, without an error.
      if (this.file.write(data, { at }) === data.length && !this.spare.isLast()) return;
    } catch (error) {
      if (!isQuotaError(error)) throw error;
    }
    this.isFull = true;
    // It is of no use any more, and others need the room.
    this.file.truncate(0);
    throw new DOMException('The storage is full.', 'QuotaExceededError');
  }
}
