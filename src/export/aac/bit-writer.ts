/** Collects bits, the most significant one first. */
export class BitWriter {
  private readonly bytes: Uint8Array;
  private pending = 0;
  private pendingBits = 0;
  private position = 0;

  constructor(maxBytes: number) {
    this.bytes = new Uint8Array(maxBytes);
  }

  /** Bits written since the last `finish`. */
  get length(): number {
    return this.position * 8 + this.pendingBits;
  }

  /** `value` must fit in `bits`, at most 24. */
  put(value: number, bits: number): void {
    this.pending = (this.pending << bits) | value;
    this.pendingBits += bits;
    while (this.pendingBits >= 8) {
      this.pendingBits -= 8;
      this.bytes[this.position++] = this.pending >>> this.pendingBits;
    }
    this.pending &= (1 << this.pendingBits) - 1;
  }

  /** Fills the last byte with zeros, returns a copy of everything and starts again. */
  finish(): Uint8Array<ArrayBuffer> {
    if (this.pendingBits > 0) this.put(0, 8 - this.pendingBits);
    if (this.position > this.bytes.length) throw new Error('The packet is larger than its buffer.');
    const result = this.bytes.slice(0, this.position);
    this.position = 0;
    return result;
  }
}
