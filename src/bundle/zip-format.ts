/** The records of a ZIP file, as in PKWARE's APPNOTE 6.3. Sizes and places above 32 bits go into ZIP64 fields. */

export const LOCAL = 0x04034b50;
export const CENTRAL = 0x02014b50;
export const END = 0x06054b50;
export const END64 = 0x06064b50;
export const LOCATOR64 = 0x07064b50;

export const LOCAL_SIZE = 30;
export const CENTRAL_SIZE = 46;
export const END_SIZE = 22;
export const END64_SIZE = 56;
export const LOCATOR64_SIZE = 20;

/** What a field holds when the real number is in a ZIP64 field. */
export const FULL16 = 0xffff;
export const FULL32 = 0xffffffff;
export const EXTRA_ZIP64 = 0x0001;

export const STORED = 0;
export const DEFLATED = 8;
export const FLAG_ENCRYPTED = 0x0001;
/** The checksum and the sizes come after the content, and are zero before it. */
export const FLAG_SIZES_LATER = 0x0008;
export const FLAG_UTF8 = 0x0800;

const EXTRA_TIME = 0x5455;
const VERSION = 20;
const VERSION_ZIP64 = 45;
/** Made on Unix, so that the permissions below are understood. */
const MADE_BY = 3 << 8;
const PLAIN_FILE = 0o100644;

export interface EntryFacts {
  name: Uint8Array;
  size: number;
  crc: number;
  /** Where its local header begins. */
  offset: number;
  /** Milliseconds since 1970. */
  modified: number;
}

/** Writes little-endian numbers one after the other. */
class Fields {
  private readonly view: DataView<ArrayBuffer>;
  private at = 0;

  constructor(size: number) {
    this.view = new DataView(new ArrayBuffer(size));
  }

  u16(...values: number[]): this {
    for (const v of values) this.view.setUint16((this.at += 2) - 2, v, true);
    return this;
  }

  u32(...values: number[]): this {
    for (const v of values) this.view.setUint32((this.at += 4) - 4, v, true);
    return this;
  }

  u64(...values: number[]): this {
    for (const v of values) this.view.setBigUint64((this.at += 8) - 8, BigInt(v), true);
    return this;
  }

  bytes(...parts: Uint8Array[]): this {
    for (const part of parts) {
      new Uint8Array(this.view.buffer).set(part, this.at);
      this.at += part.length;
    }
    return this;
  }

  done(): Uint8Array<ArrayBuffer> {
    return new Uint8Array(this.view.buffer);
  }
}

const fit32 = (value: number): number => Math.min(value, FULL32);

/** The local date and time in steps of two seconds, between 1980 and 2107. */
function dosTime(modified: number): [time: number, date: number] {
  const d = new Date(modified);
  const year = d.getFullYear();
  if (!(year >= 1980)) return [0, (1 << 5) | 1];
  if (year > 2107) return [0xbf7d, 0xff9f];
  return [(d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()];
}

/** The same in seconds since 1970, without a time zone to get wrong. */
function timeExtra(modified: number): Uint8Array {
  const seconds = Math.floor(modified / 1000);
  if (!(seconds >= 0 && seconds < 2 ** 31)) return new Uint8Array();
  return new Fields(9).u16(EXTRA_TIME, 5).bytes(Uint8Array.of(1)).u32(seconds).done();
}

const isLarge = (size: number): boolean => size >= FULL32;

/** All entries are stored, so the packed and the real size are the same. */
export function localHeader({ name, size, crc, modified }: EntryFacts): Uint8Array<ArrayBuffer> {
  const large = isLarge(size) ? new Fields(20).u16(EXTRA_ZIP64, 16).u64(size, size).done() : new Uint8Array();
  const time = timeExtra(modified);
  return new Fields(LOCAL_SIZE + name.length + large.length + time.length)
    .u32(LOCAL).u16(isLarge(size) ? VERSION_ZIP64 : VERSION, FLAG_UTF8, STORED, ...dosTime(modified))
    .u32(crc, fit32(size), fit32(size)).u16(name.length, large.length + time.length)
    .bytes(name, large, time).done();
}

export function centralHeader({ name, size, crc, offset, modified }: EntryFacts): Uint8Array<ArrayBuffer> {
  const wide = [...(isLarge(size) ? [size, size] : []), ...(offset >= FULL32 ? [offset] : [])];
  const large = wide.length ? new Fields(4 + wide.length * 8).u16(EXTRA_ZIP64, wide.length * 8).u64(...wide).done() : new Uint8Array();
  const time = timeExtra(modified);
  const version = wide.length ? VERSION_ZIP64 : VERSION;
  return new Fields(CENTRAL_SIZE + name.length + large.length + time.length)
    .u32(CENTRAL).u16(MADE_BY | VERSION_ZIP64, version, FLAG_UTF8, STORED, ...dosTime(modified))
    .u32(crc, fit32(size), fit32(size)).u16(name.length, large.length + time.length, 0, 0, 0)
    .u32((PLAIN_FILE << 16) >>> 0, fit32(offset))
    .bytes(name, large, time).done();
}

/** What comes after the directory: `count` entries in `size` bytes, starting at `offset`. */
export function endOfDirectory(count: number, size: number, offset: number): Uint8Array<ArrayBuffer> {
  const large = count >= FULL16 || size >= FULL32 || offset >= FULL32;
  const fields = new Fields((large ? END64_SIZE + LOCATOR64_SIZE : 0) + END_SIZE);
  if (large) {
    fields.u32(END64).u64(END64_SIZE - 12).u16(MADE_BY | VERSION_ZIP64, VERSION_ZIP64).u32(0, 0).u64(count, count, size, offset);
    fields.u32(LOCATOR64, 0).u64(offset + size).u32(1);
  }
  const few = Math.min(count, FULL16);
  return fields.u32(END).u16(0, 0, few, few).u32(fit32(size), fit32(offset)).u16(0).done();
}
