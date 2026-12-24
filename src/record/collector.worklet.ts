/** Runs in the thread that computes sound, and hands on what comes in, mixed to one channel, in even pieces. */

/** What the page gets. The array's memory goes with it. */
export interface Collected {
  samples: Float32Array<ArrayBuffer>;
  /** Context time of the first sample. */
  at: number;
}

declare const currentFrame: number;
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

const PIECE = 1024;

registerProcessor('collector', class extends AudioWorkletProcessor {
  private piece = new Float32Array(PIECE);
  private filled = 0;

  /** Without a connected source there are no channels; that counts as silence, so that no time is lost. */
  process([input]: Float32Array[][]): boolean {
    const channels = input ?? [];
    const length = channels[0]?.length ?? 128;
    for (let i = 0; i < length; i++) {
      let sum = 0;
      for (const channel of channels) sum += channel[i]!;
      this.piece[this.filled++] = channels.length > 1 ? sum / channels.length : sum;
      if (this.filled < PIECE) continue;
      const message: Collected = { samples: this.piece, at: (currentFrame + i + 1 - PIECE) / sampleRate };
      this.port.postMessage(message, [this.piece.buffer]);
      this.piece = new Float32Array(PIECE);
      this.filled = 0;
    }
    return true;
  }
});
