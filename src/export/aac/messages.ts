import type { EncoderConfig } from './encoder';

/** To the worker. Everything after `start` is answered in order, under the same number. */
export type Request =
  | { type: 'start'; config: EncoderConfig }
  | { type: 'encode'; id: number; planes: Float32Array<ArrayBuffer>[] }
  | { type: 'flush'; id: number };

export type Reply =
  | { id: number; /** The packets one after the other. */ data: ArrayBuffer; sizes: number[] }
  | { id: number; error: string };
