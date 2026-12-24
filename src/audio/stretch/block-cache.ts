type Samples = Float32Array<ArrayBuffer>[];

/** Blocks kept: 40 seconds of sound, 16 MB in stereo at 48 kHz. */
const LIMIT = 12;

/**
 * Finished and promised blocks of stretched sound, for all streams of a player or an export. Clips that were cut from
 * the same recording need the same blocks, and so does playing something again.
 */
export class BlockCache {
  private readonly blocks = new Map<string, Promise<Samples | null>>();

  /** Null: whoever was making the block stopped halfway. */
  get(key: string): Promise<Samples | null> | undefined {
    const block = this.blocks.get(key);
    if (block) {
      // The one used last goes to the end.
      this.blocks.delete(key);
      this.blocks.set(key, block);
    }
    return block;
  }

  set(key: string, block: Promise<Samples | null>): void {
    this.blocks.set(key, block);
    const forget = () => { if (this.blocks.get(key) === block) this.blocks.delete(key); };
    block.then((samples) => { if (!samples) forget(); }, forget);
    if (this.blocks.size > LIMIT) this.blocks.delete(this.blocks.keys().next().value!);
  }

  clear(): void {
    this.blocks.clear();
  }
}
