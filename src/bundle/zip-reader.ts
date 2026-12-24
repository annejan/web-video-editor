import {
  CENTRAL, CENTRAL_SIZE, DEFLATED, END, END64, END64_SIZE, END_SIZE, EXTRA_ZIP64, FLAG_ENCRYPTED, FLAG_SIZES_LATER, FLAG_UTF8,
  FULL16, FULL32, LOCAL, LOCAL_SIZE, LOCATOR64, LOCATOR64_SIZE, STORED,
} from './zip-format';

/**
 * Reads the list of contents of a ZIP file that may have been made by any program, or by somebody who means harm. Every
 * number in it is checked against the others and against the size of the file before it is used.
 */

/** The message is meant for the user as it is. */
export class ZipError extends Error {
  override name = 'ZipError';
}

export interface ZipEntry {
  /** With `/` between folders; a folder itself ends with one. */
  name: string;
  /** What the archive says about the content: size, packed size and checksum. Checked while it is read. */
  size: number;
  packed: number;
  crc: number;
  method: number;
  flags: number;
  /** Where its local header begins, and the first byte that belongs to something else. */
  offset: number;
  limit: number;
}

/** Many times more than a project needs, and few enough to go through in a moment. */
export const MAX_ENTRIES = 100_000;
const MAX_DIRECTORY = 64 * 1024 * 1024;
/** Deflate cannot make anything smaller than this. */
const MAX_RATIO = 1032;

const damaged = (what: string): ZipError =>
  new ZipError(`The file is damaged: ${what}. Copy or download it again.`);

export async function bytesOf(file: Blob, from: number, length: number): Promise<DataView<ArrayBuffer>> {
  const data = await file.slice(from, from + length).arrayBuffer();
  if (data.byteLength !== length) throw damaged('it is shorter than it should be');
  return new DataView(data);
}

const wide = (view: DataView, at: number): number => {
  const value = Number(view.getBigUint64(at, true));
  if (!Number.isSafeInteger(value)) throw damaged('a number in it is impossible');
  return value;
};

interface Directory {
  count: number;
  size: number;
  offset: number;
  /** Where the records that describe it begin. */
  end: number;
}

async function findDirectory(file: Blob): Promise<Directory> {
  const start = file.size >= 4 ? (await bytesOf(file, 0, 4)).getUint32(0, true) : 0;
  const tail = await bytesOf(file, Math.max(0, file.size - END_SIZE - FULL16), Math.min(file.size, END_SIZE + FULL16));
  const tailAt = file.size - tail.byteLength;
  let at = tail.byteLength - END_SIZE;
  // A comment of any length may follow it, and the record says how long that is.
  while (at >= 0 && !(tail.getUint32(at, true) === END && at + END_SIZE + tail.getUint16(at + 20, true) === tail.byteLength)) at--;
  if (at < 0) {
    if (start === LOCAL) throw new ZipError('The file is damaged or was cut short: the list of what is in it, at its end, is missing. Copy or download it again.');
    throw new ZipError('This is not a ZIP file.');
  }
  const disks = [tail.getUint16(at + 4, true), tail.getUint16(at + 6, true)];
  const here = tail.getUint16(at + 8, true);
  const plain: Directory = {
    count: tail.getUint16(at + 10, true), size: tail.getUint32(at + 12, true), offset: tail.getUint32(at + 16, true), end: tailAt + at,
  };
  const locatorAt = plain.end - LOCATOR64_SIZE;
  const locator = locatorAt >= 0 ? await bytesOf(file, locatorAt, LOCATOR64_SIZE) : null;
  if (locator?.getUint32(0, true) !== LOCATOR64) {
    if (disks.some((d) => d !== 0) || here !== plain.count) throw new ZipError('This is one part of a ZIP file that was divided. Join the parts first.');
    return plain;
  }
  const end = wide(locator, 8);
  if (end + END64_SIZE > locatorAt) throw damaged('its end does not fit together');
  const record = await bytesOf(file, end, END64_SIZE);
  if (record.getUint32(0, true) !== END64 || end + 12 + wide(record, 4) !== locatorAt) throw damaged('its end does not fit together');
  return { count: wide(record, 32), size: wide(record, 40), offset: wide(record, 48), end };
}

export async function readDirectory(file: Blob): Promise<ZipEntry[]> {
  const { count, size, offset, end } = await findDirectory(file);
  if (count > MAX_ENTRIES || size > MAX_DIRECTORY) throw new ZipError(`There are too many files in it: ${count}. That is no project.`);
  if (offset + size !== end || size < count * CENTRAL_SIZE) throw damaged('its list of contents is not where it should be');
  const view = await bytesOf(file, offset, size);
  const entries: ZipEntry[] = [];
  let at = 0;
  while (at < size) {
    if (at + CENTRAL_SIZE > size || view.getUint32(at, true) !== CENTRAL) throw damaged('its list of contents cannot be read');
    const [nameSize, extraSize, commentSize] = [28, 30, 32].map((o) => view.getUint16(at + o, true)) as [number, number, number];
    const next = at + CENTRAL_SIZE + nameSize + extraSize + commentSize;
    if (next > size || entries.length === count) throw damaged('its list of contents cannot be read');
    const extra = new DataView(view.buffer, at + CENTRAL_SIZE + nameSize, extraSize);
    const flags = view.getUint16(at + 8, true);
    const numbers = sizesOf(view.getUint32(at + 24, true), view.getUint32(at + 20, true), view.getUint32(at + 42, true), extra);
    entries.push({
      name: nameOf(new Uint8Array(view.buffer, at + CENTRAL_SIZE, nameSize), flags),
      ...numbers, crc: view.getUint32(at + 16, true), method: view.getUint16(at + 10, true), flags, limit: offset,
    });
    at = next;
  }
  if (entries.length !== count) throw damaged('its list of contents is incomplete');
  checkPlaces(entries);
  return entries;
}

/** The size, the packed size and the place, from the ZIP64 field where they are too large for their own. */
function sizesOf(size: number, packed: number, offset: number, extra: DataView): { size: number; packed: number; offset: number } {
  if (size !== FULL32 && packed !== FULL32 && offset !== FULL32) return { size, packed, offset };
  const field = findExtra(extra, EXTRA_ZIP64);
  let at = 0;
  const real = (value: number): number => {
    if (value !== FULL32 || !field) return value;
    if (at + 8 > field.byteLength) throw damaged('the size of a file in it is missing');
    return wide(field, (at += 8) - 8);
  };
  return { size: real(size), packed: real(packed), offset: real(offset) };
}

export function findExtra(extra: DataView, id: number): DataView | null {
  let at = 0;
  while (at + 4 <= extra.byteLength) {
    const length = extra.getUint16(at + 2, true);
    if (at + 4 + length > extra.byteLength) return null;
    if (extra.getUint16(at, true) === id) return new DataView(extra.buffer, extra.byteOffset + at + 4, length);
    at += 4 + length;
  }
  return null;
}

/**
 * Programs that do not say so may still write UTF-8. Of anything else only the plain letters are certain; the others become
 * signs that stand for nothing, so that different names stay different. See `finderIn` in open.ts.
 */
export function nameOf(bytes: Uint8Array, flags: number): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes).replaceAll('\\', '/');
  } catch {
    if (flags & FLAG_UTF8) throw damaged('the name of a file in it cannot be read');
    return Array.from(bytes, (b) => String.fromCharCode(b < 0x80 ? b : 0xe000 + b)).join('').replaceAll('\\', '/');
  }
}

/** Nothing may lie outside the archive's own folder, be there twice, or share bytes with something else. */
function checkPlaces(entries: ZipEntry[]): void {
  const names = new Set<string>();
  for (const { name, size, packed, method } of entries) {
    if (name === '' || /^\/|^[a-z]:|\0/i.test(name) || name.split('/').includes('..')) {
      throw new ZipError('This ZIP file is not safe: the name of a file in it points to a place outside it.');
    }
    if (names.has(name)) throw new ZipError(`This ZIP file is not safe: it has two files with the name “${name}”.`);
    names.add(name);
    if (method === STORED ? packed !== size : size > (packed + 1) * MAX_RATIO) throw damaged(`the size of “${name}” is wrong`);
  }
  let before: ZipEntry | null = null;
  for (const entry of entries.toSorted((a, b) => a.offset - b.offset)) {
    if (before) before.limit = Math.min(before.limit, entry.offset);
    before = entry;
  }
  for (const { name, offset, packed, limit } of entries) {
    if (offset + LOCAL_SIZE + packed > limit) throw damaged(`“${name}” does not fit in its place`);
  }
}

/** Where the packed content of an entry begins. Its own header has to agree with the list. */
export async function contentStart(file: Blob, entry: ZipEntry): Promise<number> {
  const { name, offset, limit } = entry;
  if (entry.flags & FLAG_ENCRYPTED) throw new ZipError(`“${name}” is protected with a password. Unpack the file and pack it again without one.`);
  if (entry.method !== STORED && entry.method !== DEFLATED) {
    throw new ZipError(`“${name}” was packed in a way that cannot be opened here. Unpack the file and pack it again as an ordinary ZIP file.`);
  }
  const wrong = damaged(`the two descriptions of “${name}” do not agree`);
  const header = await bytesOf(file, offset, LOCAL_SIZE);
  if (header.getUint32(0, true) !== LOCAL) throw wrong;
  const [flags, method] = [header.getUint16(6, true), header.getUint16(8, true)];
  const [nameSize, extraSize] = [header.getUint16(26, true), header.getUint16(28, true)];
  const start = offset + LOCAL_SIZE + nameSize + extraSize;
  if (start + entry.packed > limit || method !== entry.method) throw wrong;
  const rest = await bytesOf(file, offset + LOCAL_SIZE, nameSize + extraSize);
  if (nameOf(new Uint8Array(rest.buffer, 0, nameSize), flags) !== name) throw wrong;
  if (!(flags & FLAG_SIZES_LATER)) {
    const { size, packed } = sizesOf(header.getUint32(22, true), header.getUint32(18, true), 0, new DataView(rest.buffer, nameSize));
    if (size !== entry.size || packed !== entry.packed || header.getUint32(14, true) !== entry.crc) throw wrong;
  }
  return start;
}
