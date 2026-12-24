import type { Id } from '../core/types';

/** Folder in the browser's own file system with recordings that are not finished: `<id>.wav`, and `<id>.json` about it. */
export const FOLDER = 'recordings';
export const soundName = (id: Id): string => `${id}.wav`;
export const noteName = (id: Id): string => `${id}.json`;
/** The same sound after its speed was corrected. */
export const correctedName = (id: Id): string => `${id}.corrected`;

/** What has to be known to put a recording in its place when the page did not live to do it. */
export interface TakeNote {
  /** Of the file. */
  name: string;
  projectId: Id;
  projectName: string;
  trackId: Id | null;
  /** Frame at which playback began. */
  start: number;
  /** Timeline seconds of the first sample; null until that is known. */
  offset: number | null;
}

export type TakeOrder =
  | { type: 'open'; id: Id; sampleRate: number; note: TakeNote }
  | { type: 'samples'; samples: Float32Array<ArrayBuffer> }
  | { type: 'note'; note: TakeNote }
  /** Completes the file. With a `drift` a corrected copy is made too, in which a second lasts 1 + drift seconds. */
  | { type: 'finish'; drift: number };

/** `ready` answers `open`. `failed` may come at any time; what was written until then is still there. */
export type TakeReply =
  | { type: 'ready' }
  | { type: 'finished'; samples: number; corrected: boolean }
  | { type: 'failed'; full: boolean; message: string };
