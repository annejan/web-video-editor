import type { Id } from '../core/types';

/** Milliseconds between looks at whether the user needs the computer, and for how long it has to be quiet. */
export const LOOK_EVERY = 100;
export const QUIET = 1000;

/** What the page asks of the worker. One order at a time, except for `pause` and `cancel`, which concern the one before. */
export type ProxyOrder =
  | { type: 'make'; assetId: Id; file: File }
  /** Decodes for a moment, to learn how heavy the file is for this computer. */
  | { type: 'weigh'; file: File }
  | { type: 'pause'; paused: boolean }
  | { type: 'cancel' };

/** Why there can be no proxy; the page has the words for it. */
export type Refusal = 'codec' | 'undecodable' | 'transparent' | 'size-changes' | 'damaged' | 'full' | 'unreadable' | 'graphics';

export type ProxyReply =
  /** Its turn has come: other tabs may have had theirs first. */
  | { type: 'started' }
  /** Seconds of the film that are done. */
  | { type: 'progress'; seconds: number }
  /** The proxy is stored. */
  | { type: 'made' }
  | { type: 'weighed'; weight: Weight | null }
  | { type: 'refused'; reason: Refusal }
  | { type: 'cancelled' }
  | { type: 'failed'; message: string };

export interface Weight {
  /** Pictures that this computer decodes in a second. */
  speed: number;
  /** Pictures from one key frame to the next. */
  keyDistance: number;
  /** Pictures that the film shows in a second. */
  fps: number;
}
