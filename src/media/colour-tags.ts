/**
 * Writes how colours are coded into the video itself. Firefox converts pictures to RGB while it decodes them, and goes
 * by the video alone: it ignores the colour space in the decoder's configuration.
 */

/** As numbered in H.264. */
const BT709 = 1;
const BT601 = 6;
const UNSPECIFIED = 2;
/** Profiles whose parameters begin with the chroma format and bit depths. */
const HIGH_PROFILES = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135]);
const SPS = 7;

/** Colour spaces as numbered in VP9. */
export const VP9_BT601 = 1;
export const VP9_BT709 = 2;

/** Fills in the colour space of a VP9 key frame where that was left open. */
export function tagVp9KeyFrame(data: Uint8Array, colorSpace: number): void {
  // Frame marker, profile 0, key frame, start code; then three bits of colour space, 0 for unknown.
  const isKeyFrame = (data[0]! & 0b1111_1100) === 0b1000_0000 && data[1] === 0x49 && data[2] === 0x83 && data[3] === 0x42;
  if (isKeyFrame && data[4]! >> 5 === 0) data[4]! |= colorSpace << 5;
}

/** An H.264 decoder description (avcC) that names the BT.601 matrix, unless it names one already. */
export function tagAvcDescription(description: Uint8Array): Uint8Array<ArrayBuffer> {
  const parts = [description.subarray(0, 6)];
  let at = 6;
  for (let i = description[5]! & 0x1f; i > 0; i--) {
    const end = at + 2 + description[at]! * 256 + description[at + 1]!;
    if (!(end <= description.length)) throw new RangeError('The H.264 description breaks off.');
    const sps = tagAvcSps(description.subarray(at + 2, end));
    parts.push(Uint8Array.of(sps.length >> 8, sps.length & 255), sps);
    at = end;
  }
  return join([...parts, description.subarray(at)]);
}

/** The same for a packet that carries its parameters itself, between start codes. */
export function tagAvcPacket(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  let copied = 0;
  for (let i = 0; i + 3 < data.length; i++) {
    if (data[i] !== 0 || data[i + 1] !== 0 || data[i + 2] !== 1 || (data[i + 3]! & 31) !== SPS) continue;
    const start = i + 3;
    let end = start;
    while (end < data.length && !(data[end] === 0 && data[end + 1] === 0 && data[end + 2]! <= 1)) end++;
    parts.push(data.subarray(copied, start), tagAvcSps(data.subarray(start, end)));
    copied = end;
    i = end - 1;
  }
  return join([...parts, data.subarray(copied)]);
}

/** One sequence parameter set, with its header byte. */
function tagAvcSps(sps: Uint8Array): Uint8Array {
  const bits = new Bits(unescape(sps));
  bits.skipToVui();
  // Primaries, transfer and matrix.
  const description = [1, ...toBits(BT709, 8), ...toBits(BT709, 8), ...toBits(BT601, 8)];
  // Format of the source unspecified, limited range.
  const signal = [1, 1, 0, 1, 0, ...description];
  if (!bits.flag()) {
    // Five parts of the usability information that are not there, after the two before the signal.
    bits.replace(1, [1, 0, 0, ...signal, 0, 0, 0, 0, 0, 0]);
  } else {
    if (bits.flag() && bits.number(8) === 255) bits.number(32);
    if (bits.flag()) bits.flag();
    if (!bits.flag()) {
      bits.replace(1, signal);
    } else {
      bits.number(4);
      if (!bits.flag()) {
        bits.replace(1, description);
      } else {
        bits.number(16);
        if (bits.number(8) !== UNSPECIFIED) return sps;
        bits.replace(8, toBits(BT601, 8));
      }
    }
  }
  return escape(bits.toBytes());
}

/** Reads and changes data bit by bit. Parameter sets are a few dozen bytes. */
class Bits {
  private readonly bits: number[];
  private at = 0;

  constructor(data: Uint8Array) {
    this.bits = [...data].flatMap((byte) => toBits(byte, 8));
    // The last 1 marks the end.
    this.bits.length = Math.max(0, this.bits.lastIndexOf(1));
  }

  number(count: number): number {
    if (this.at + count > this.bits.length) throw new RangeError('The H.264 parameters break off.');
    let value = 0;
    for (let i = 0; i < count; i++) value = value * 2 + this.bits[this.at++]!;
    return value;
  }

  flag(): boolean {
    return this.number(1) === 1;
  }

  /** Exponential-Golomb code. */
  private code(): number {
    let zeros = 0;
    while (!this.flag()) zeros++;
    return 2 ** zeros - 1 + this.number(zeros);
  }

  /** The same with a sign. */
  private signed(): number {
    const code = this.code();
    return code % 2 === 1 ? (code + 1) / 2 : -code / 2;
  }

  /** Moves from the start of a parameter set to the flag for the usability information. */
  skipToVui(): void {
    this.number(8);
    const profile = this.number(8);
    this.number(16);
    this.code();
    if (HIGH_PROFILES.has(profile)) {
      const chroma = this.code();
      if (chroma === 3) this.flag();
      this.code();
      this.code();
      this.flag();
      if (this.flag()) for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) if (this.flag()) this.skipScalingList(i < 6 ? 16 : 64);
    }
    this.code();
    const order = this.code();
    if (order === 0) {
      this.code();
    } else if (order === 1) {
      this.flag();
      this.code();
      this.code();
      for (let i = this.code(); i > 0; i--) this.code();
    }
    this.code();
    this.flag();
    this.code();
    this.code();
    if (!this.flag()) this.flag();
    this.flag();
    if (this.flag()) for (let i = 0; i < 4; i++) this.code();
  }

  private skipScalingList(size: number): void {
    let last = 8;
    for (let i = 0; i < size; i++) {
      const next = (last + this.signed() + 256) % 256;
      if (next === 0) return;
      last = next;
    }
  }

  /** Puts other bits in the place of the last `count` that were read. */
  replace(count: number, bits: number[]): void {
    this.bits.splice(this.at - count, count, ...bits);
  }

  toBytes(): Uint8Array {
    const bits = [...this.bits, 1];
    return Uint8Array.from({ length: Math.ceil(bits.length / 8) }, (_, i) =>
      Array.from({ length: 8 }, (_unused, k) => bits[i * 8 + k] ?? 0).reduce((byte, bit) => byte * 2 + bit, 0));
  }
}

const toBits = (value: number, count: number): number[] => Array.from({ length: count }, (_, i) => (value >> (count - 1 - i)) & 1);

/** Takes out the bytes that keep start codes from appearing in the data. */
const unescape = (data: Uint8Array): Uint8Array => data.filter((byte, i) => !(byte === 3 && i > 1 && data[i - 1] === 0 && data[i - 2] === 0));

function escape(data: Uint8Array): Uint8Array {
  const result: number[] = [];
  let zeros = 0;
  for (const byte of data) {
    if (zeros >= 2 && byte <= 3) {
      result.push(3);
      zeros = 0;
    }
    result.push(byte);
    zeros = byte === 0 ? zeros + 1 : 0;
  }
  return Uint8Array.from(result);
}

function join(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    result.set(part, at);
    at += part.length;
  }
  return result;
}
