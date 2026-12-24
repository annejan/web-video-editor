/** One block of a stretched sound, see Stretcher. */
export interface StretchJob {
  rate: number;
  speed: number;
  block: number;
  /** The samples of sourceRange(block), one array per channel. */
  source: Float32Array<ArrayBuffer>[];
}

/** The worker says 'ready' once, and then answers each job. */
export type StretchReply = 'ready' | { samples: Float32Array<ArrayBuffer>[] } | { error: string };
