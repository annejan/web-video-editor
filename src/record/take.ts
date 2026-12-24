import { endWorker, keepWorker } from '../core/keep-worker';
import type { Id } from '../core/types';
import { sweepSpareRoom } from '../media/spare-room';
import {
  correctedName, FOLDER, noteName, soundName, type TakeNote, type TakeOrder, type TakeReply,
} from './take-protocol';
import { encodeSamples, HEADER_BYTES, SAMPLE_BYTES, samplesIn, wavHeader } from './wav';

/** Where the sound of one recording goes while it is made. */
export interface Take {
  /** False: it only exists in this page, because the browser does not let the page store files. */
  readonly stored: boolean;
  add(samples: Float32Array<ArrayBuffer>): void;
  note(note: TakeNote): void;
  /** `drift` is what the microphone's clock is off by, see `Fit`. */
  finish(drift: number): Promise<FinishedTake>;
  /** Throws away what there is. */
  discard(): Promise<void>;
  /** Leaves the files where they are, for interruptedTakes() to find. */
  release(): void;
}

export interface FinishedTake {
  file: File;
  /** The file in the browser's own file system. */
  handle: FileSystemFileHandle | null;
  seconds: number;
  /** Whether the drift was taken out of the file. */
  corrected: boolean;
}

const MIME = 'audio/wav';
const lockName = (id: Id) => `vidr-recording:${id}`;
/** A worker that says nothing for so long, in milliseconds, will not say anything. */
const START_TIMEOUT = 8000;

/** Tells other tabs that this recording is being made. Lasts until released or the page closes. */
function hold(id: Id): Promise<() => void> {
  if (!navigator.locks) return Promise.resolve(() => {});
  return new Promise((resolve) => {
    navigator.locks.request(lockName(id), () => new Promise<void>((release) => resolve(release))).catch(() => resolve(() => {}));
  });
}

async function takeFolder(create: boolean): Promise<FileSystemDirectoryHandle | null> {
  try {
    return await (await navigator.storage.getDirectory()).getDirectoryHandle(FOLDER, { create });
  } catch {
    return null;
  }
}

async function removeFiles(id: Id): Promise<void> {
  const folder = await takeFolder(false);
  for (const name of [soundName(id), correctedName(id), noteName(id)]) await folder?.removeEntry(name).catch(() => {});
  // The worker may have been stopped before it gave that back.
  await sweepSpareRoom();
}

/** `onProblem` is told when nothing more can be stored; what came before can still be had with finish(). */
export async function openTake(sampleRate: number, note: TakeNote, onProblem: (full: boolean, message: string) => void): Promise<Take> {
  const id = crypto.randomUUID();
  const release = await hold(id);
  try {
    return await openStored(id, sampleRate, note, onProblem, release);
  } catch (error) {
    // A private window, for example.
    console.warn('The recording is kept in memory only.', error);
    release();
    return openInMemory(sampleRate, note.name);
  }
}

async function openStored(
  id: Id, sampleRate: number, note: TakeNote, onProblem: (full: boolean, message: string) => void, release: () => void,
): Promise<Take> {
  const worker = keepWorker(new Worker(new URL('./take.worker.ts', import.meta.url), { type: 'module' }));
  let waiting: { order: TakeOrder['type']; answer: (reply: TakeReply) => void } | null = null;
  const send = (order: TakeOrder, transfer: Transferable[] = []) => worker.postMessage(order, transfer);
  const replyTo = (order: TakeOrder['type']) => new Promise<TakeReply>((answer) => { waiting = { order, answer }; });
  const hear = (message: TakeReply) => {
    // Sound that could not be stored may still be reported while the end is being written, which can succeed all the same.
    if (message.type === 'failed' && message.order !== null && message.order !== waiting?.order) {
      onProblem(message.full, message.message);
      return;
    }
    const asked = waiting;
    waiting = null;
    if (asked) asked.answer(message);
    else if (message.type === 'failed') onProblem(message.full, message.message);
  };
  worker.onmessage = ({ data }: MessageEvent<TakeReply>) => hear(data);
  worker.onerror = (event) => {
    event.preventDefault();
    hear({ type: 'failed', order: null, full: false, message: event.message });
  };
  const close = async (): Promise<void> => {
    endWorker(worker);
    await removeFiles(id);
    release();
  };

  const opened = replyTo('open');
  send({ type: 'open', id, sampleRate, note });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<TakeReply>((resolve) => {
    timer = setTimeout(() => resolve({ type: 'failed', order: 'open', full: false, message: 'no answer' }), START_TIMEOUT);
  });
  const first = await Promise.race([opened, timeout]);
  clearTimeout(timer);
  if (first.type === 'failed') {
    endWorker(worker);
    await removeFiles(id);
    throw new Error(first.message);
  }

  return {
    stored: true,
    add: (samples) => send({ type: 'samples', samples }, [samples.buffer]),
    note: (next) => send({ type: 'note', note: next }),
    async finish(drift) {
      const finished = replyTo('finish');
      send({ type: 'finish', drift });
      const result = await finished;
      endWorker(worker);
      const { samples, corrected } = result.type === 'finished' ? result : { samples: null, corrected: false };
      const handle = await (await takeFolder(false))!.getFileHandle(corrected ? correctedName(id) : soundName(id));
      const stored = await handle.getFile();
      return {
        // Without an end in its header it can still be read, and what there is counts.
        file: samples === null ? completed(stored, sampleRate, note.name) : new File([stored], note.name, { type: MIME, lastModified: stored.lastModified }),
        handle: samples === null ? null : handle,
        seconds: (samples ?? samplesIn(stored.size)) / sampleRate,
        corrected,
      };
    },
    discard: close,
    release: () => {
      endWorker(worker);
      release();
    },
  };
}

/** A copy of a file that was cut short, with a header that says how long it is. Reads nothing yet. */
function completed(stored: File, sampleRate: number, name: string): File {
  const samples = samplesIn(stored.size);
  const sound = stored.slice(HEADER_BYTES, HEADER_BYTES + samples * SAMPLE_BYTES);
  return new File([wavHeader(sampleRate, samples), sound, new Uint8Array(samples % 2)], name, { type: MIME, lastModified: stored.lastModified });
}

/** The browser moves large blobs out of the memory by itself. */
function openInMemory(sampleRate: number, name: string): Take {
  const parts: Blob[] = [];
  let samples = 0;
  return {
    stored: false,
    add(more) {
      parts.push(new Blob([encodeSamples(more)]));
      samples += more.length;
      if (parts.length >= 500) parts.splice(0, parts.length, new Blob(parts));
    },
    note() {},
    finish: () => Promise.resolve({
      file: new File([wavHeader(sampleRate, samples), ...parts, new Uint8Array(samples % 2)], name, { type: MIME }),
      handle: null,
      seconds: samples / sampleRate,
      corrected: false,
    }),
    discard: () => Promise.resolve(),
    release() {},
  };
}

/** A recording that was cut short, because the tab was closed or crashed. */
export interface InterruptedTake {
  file: File;
  seconds: number;
  /** Null when even that was lost. */
  note: TakeNote | null;
  discard(): Promise<void>;
}

/** What earlier pages left behind. Recordings that another tab is making are left out. */
export async function interruptedTakes(): Promise<InterruptedTake[]> {
  const folder = await takeFolder(false);
  if (!folder) return [];
  const ids: Id[] = [];
  for await (const name of folder.keys()) if (name.endsWith('.wav')) ids.push(name.slice(0, -4));
  const found: InterruptedTake[] = [];
  for (const id of ids) {
    const take = await inspect(folder, id).catch(() => null);
    if (take) found.push(take);
  }
  return found.sort((a, b) => a.file.lastModified - b.file.lastModified);
}

async function isHeld(id: Id): Promise<boolean> {
  if (!navigator.locks) return false;
  return navigator.locks.request(lockName(id), { ifAvailable: true }, (lock) => lock === null);
}

async function inspect(folder: FileSystemDirectoryHandle, id: Id): Promise<InterruptedTake | null> {
  if (await isHeld(id)) return null;
  const stored = await (await folder.getFileHandle(soundName(id))).getFile();
  const header = await stored.slice(0, HEADER_BYTES).arrayBuffer();
  const sampleRate = header.byteLength === HEADER_BYTES ? new DataView(header).getUint32(24, true) : 0;
  const seconds = sampleRate > 0 ? samplesIn(stored.size) / sampleRate : 0;
  if (!(seconds >= MIN_SECONDS)) {
    await removeFiles(id);
    return null;
  }
  const note = await folder.getFileHandle(noteName(id)).then((handle) => handle.getFile()).then((file) => file.text()).then(readNote).catch(() => null);
  return { file: completed(stored, sampleRate, note?.name ?? 'Voice-over.wav'), seconds, note, discard: () => removeFiles(id) };
}

/** Shorter than this, nobody had begun to speak. */
const MIN_SECONDS = 0.5;

function readNote(text: string): TakeNote {
  const { name, projectId, projectName, trackId, start, offset } = JSON.parse(text) as Partial<Record<keyof TakeNote, unknown>>;
  const isText = (value: unknown): value is string => typeof value === 'string';
  if (!isText(name) || !isText(projectId) || !isText(projectName) || !Number.isInteger(start)) throw new Error('The note is damaged.');
  return {
    name, projectId, projectName, trackId: isText(trackId) ? trackId : null, start: start as number,
    offset: typeof offset === 'number' && Number.isFinite(offset) ? offset : null,
  };
}
