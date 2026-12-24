/** The CRC-32 of ZIP files, sixteen bytes at a time: a table for each place in the block. */
const TABLES = (() => {
  const tables = new Int32Array(16 * 256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let bit = 0; bit < 8; bit++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    tables[n] = c;
  }
  for (let i = 256; i < tables.length; i++) {
    const before = tables[i - 256]!;
    tables[i] = (before >>> 8) ^ tables[before & 0xff]!;
  }
  return tables;
})();

export class Crc32 {
  private state = -1;

  add(bytes: Uint8Array): void {
    const t = TABLES;
    let c = this.state;
    let i = 0;
    const single = (end: number): void => {
      for (; i < end; i++) c = (c >>> 8) ^ t[(c ^ bytes[i]!) & 0xff]!;
    };
    // Up to where whole words can be read.
    single(Math.min(bytes.length, -bytes.byteOffset & 3));
    const words = i === bytes.length ? new Int32Array() : new Int32Array(bytes.buffer, bytes.byteOffset + i, (bytes.length - i) >> 2);
    const whole = words.length & ~3;
    for (let w = 0; w < whole; w += 4) {
      // Every platform with a browser is little-endian.
      const a = words[w]! ^ c;
      const b = words[w + 1]!;
      const d = words[w + 2]!;
      const e = words[w + 3]!;
      c = t[0xf00 + (a & 0xff)]! ^ t[0xe00 + ((a >>> 8) & 0xff)]! ^ t[0xd00 + ((a >>> 16) & 0xff)]! ^ t[0xc00 + (a >>> 24)]!
        ^ t[0xb00 + (b & 0xff)]! ^ t[0xa00 + ((b >>> 8) & 0xff)]! ^ t[0x900 + ((b >>> 16) & 0xff)]! ^ t[0x800 + (b >>> 24)]!
        ^ t[0x700 + (d & 0xff)]! ^ t[0x600 + ((d >>> 8) & 0xff)]! ^ t[0x500 + ((d >>> 16) & 0xff)]! ^ t[0x400 + (d >>> 24)]!
        ^ t[0x300 + (e & 0xff)]! ^ t[0x200 + ((e >>> 8) & 0xff)]! ^ t[0x100 + ((e >>> 16) & 0xff)]! ^ t[e >>> 24]!;
    }
    i += whole * 4;
    single(bytes.length);
    this.state = c;
  }

  get value(): number {
    return ~this.state >>> 0;
  }
}
