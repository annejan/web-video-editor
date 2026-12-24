/**
 * Writes a recording to the browser's own file system while it is made. Only a worker can write into a file in place;
 * whatever a page writes is lost when it does not come to closing the file.
 */
import { holdSpareRoom, type SpareRoom } from '../media/spare-room';
import { correctSpeed } from './correct-speed';
import { correctedName, FOLDER, noteName, soundName, type TakeNote, type TakeOrder, type TakeReply } from './take-protocol';
import { decodeSamples, encodeSamples, HEADER_BYTES, SAMPLE_BYTES, wavHeader } from './wav';

/** TypeScript describes these for workers only, and this project is compiled for pages. */
interface SyncFile {
  read(into: Uint8Array, options: { at: number }): number;
  write(data: Uint8Array, options: { at: number }): number;
  truncate(size: number): void;
  flush(): void;
  close(): void;
}

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<TakeOrder>) => void) | null;
  postMessage(message: TakeReply): void;
};

/** Samples between writes, and between the moments at which the system is told to put them on the disk for good. */
const WRITE_EVERY = 12_000;
const FLUSH_EVERY = 100_000;
/** Bytes, more than the longest number has. */
const NOTE_SPARE = 64;

async function openFile(name: string): Promise<SyncFile> {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle(FOLDER, { create: true });
  const handle = await folder.getFileHandle(name, { create: true });
  const file = await (handle as unknown as { createSyncAccessHandle(): Promise<SyncFile> }).createSyncAccessHandle();
  file.truncate(0);
  return file;
}

/** A disk that is full may take a part of it only, without an error. */
function put(file: SyncFile, data: Uint8Array, at: number): void {
  if (file.write(data, { at }) < data.length) throw new DOMException('The storage is full.', 'QuotaExceededError');
}

class Take {
  private waiting: Float32Array[] = [];
  private waitingSamples = 0;
  private written = 0;
  private flushed = 0;
  /** Bytes of the note's file. */
  private noteRoom = 0;

  /** There was no room for some of it. */
  private isFull = false;

  private constructor(
    private readonly id: string, private readonly sampleRate: number, private readonly sound: SyncFile, private readonly notes: SyncFile,
    private readonly spare: SpareRoom,
  ) {}

  static async open(id: string, sampleRate: number, note: TakeNote): Promise<Take> {
    const take = new Take(id, sampleRate, await openFile(soundName(id)), await openFile(noteName(id)), await holdSpareRoom());
    put(take.sound, wavHeader(sampleRate, null), 0);
    take.note(note);
    return take;
  }

  note(note: TakeNote): void {
    const text = new TextEncoder().encode(JSON.stringify(note));
    // The first one takes room for the later ones, which are some digits longer: on a full disk those would be cut off.
    this.noteRoom = Math.max(this.noteRoom, text.length + NOTE_SPARE);
    const data = new Uint8Array(this.noteRoom).fill(0x20);
    data.set(text);
    put(this.notes, data, 0);
    this.notes.flush();
  }

  add(samples: Float32Array): void {
    this.waiting.push(samples);
    this.waitingSamples += samples.length;
    if (this.waitingSamples >= WRITE_EVERY) this.write();
  }

  /** Returns whether there is a corrected copy. */
  async finish(drift: number): Promise<{ samples: number; corrected: boolean }> {
    try {
      try {
        this.write();
      } catch (error) {
        console.warn('The last part of the recording could not be stored.', error);
        // An odd number would need another byte, for which there is no room.
        this.written -= this.written % 2;
      }
      complete(this.sound, this.sampleRate, this.written);
      this.notes.close();
      // Not enough room for a second file. Then it stays some milliseconds off.
      if (drift === 0 || this.isFull) return { samples: this.written, corrected: false };
      try {
        return { samples: await this.correct(drift), corrected: true };
      } catch (error) {
        console.warn('The speed of the recording could not be corrected.', error);
        return { samples: this.written, corrected: false };
      }
    } finally {
      this.sound.close();
      await this.spare.release();
    }
  }

  private write(): void {
    for (let samples = this.waiting[0]; samples; samples = this.waiting[0]) {
      try {
        put(this.sound, encodeSamples(samples), HEADER_BYTES + this.written * SAMPLE_BYTES);
      } catch (error) {
        this.makeRoom();
        throw error;
      }
      this.written += samples.length;
      // One by one, so that nothing comes twice when a later one fails and all is tried again.
      this.waitingSamples -= samples.length;
      this.waiting.shift();
    }
    if (this.spare.isLast()) {
      this.makeRoom();
      throw new DOMException('The storage is full.', 'QuotaExceededError');
    }
    if (this.written - this.flushed < FLUSH_EVERY) return;
    this.sound.flush();
    this.flushed = this.written;
  }

  /** The page has to be able to store the project, and what is waiting here may fit after all. */
  private makeRoom(): void {
    this.isFull = true;
    void this.spare.release();
  }

  private async correct(drift: number): Promise<number> {
    const target = await openFile(correctedName(this.id));
    let done = 0;
    try {
      put(target, wavHeader(this.sampleRate, null), 0);
      const total = correctSpeed(this.written, drift, (from, to) => {
        const bytes = new Uint8Array((to - from) * SAMPLE_BYTES);
        this.sound.read(bytes, { at: HEADER_BYTES + from * SAMPLE_BYTES });
        return decodeSamples(bytes);
      }, (samples) => {
        put(target, encodeSamples(samples), HEADER_BYTES + done * SAMPLE_BYTES);
        done += samples.length;
      });
      complete(target, this.sampleRate, total);
      return total;
    } catch (error) {
      target.truncate(0);
      throw error;
    } finally {
      target.close();
    }
  }
}

function complete(file: SyncFile, sampleRate: number, samples: number): void {
  const end = HEADER_BYTES + samples * SAMPLE_BYTES;
  // The parts of a WAV file have an even length.
  if (end % 2) put(file, new Uint8Array(1), end);
  file.truncate(end + (end % 2));
  put(file, wavHeader(sampleRate, samples), 0);
  file.flush();
}

let take: Take | null = null;
let orders: Promise<void> = Promise.resolve();

async function carryOut(order: TakeOrder): Promise<void> {
  if (order.type === 'open') {
    take = await Take.open(order.id, order.sampleRate, order.note);
    scope.postMessage({ type: 'ready' });
  } else if (order.type === 'samples') {
    take?.add(order.samples);
  } else if (order.type === 'note') {
    take?.note(order.note);
  } else if (take) {
    scope.postMessage({ type: 'finished', ...await take.finish(order.drift) });
  }
}

scope.onmessage = ({ data }) => {
  // One after the other: opening and finishing take their time.
  orders = orders.then(() => carryOut(data)).catch((error: unknown) => {
    const { name, message } = error instanceof Error ? error : new Error(String(error));
    scope.postMessage({ type: 'failed', order: data.type, full: name === 'QuotaExceededError', message });
  });
};
