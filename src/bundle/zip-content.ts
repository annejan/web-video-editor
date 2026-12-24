import { Crc32 } from './crc32';
import { contentStart, type ZipEntry, ZipError } from './zip-reader';
import { DEFLATED } from './zip-format';

const CHUNK = 4 * 1024 * 1024;

/** A part of a file, bit by bit. */
export async function* slices(file: Blob, from = 0, to = file.size): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  for (let at = from; at < to; at += CHUNK) {
    const data = new Uint8Array(await file.slice(at, Math.min(to, at + CHUNK)).arrayBuffer());
    if (data.length !== Math.min(CHUNK, to - at)) throw new ZipError('The file was changed while it was being read.');
    yield data;
  }
}

/**
 * The content of an entry in pieces. Never gives more than the size that the list says, and fails at the end when the
 * size or the checksum turns out to be wrong: what was taken until then has to be thrown away.
 */
export async function* contentOf(file: Blob, entry: ZipEntry, signal?: AbortSignal): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  const wrong = () => new ZipError(`The file is damaged: the content of “${entry.name}” is not what was put in. Copy or download it again.`);
  const start = await contentStart(file, entry);
  const crc = new Crc32();
  let size = 0;
  try {
    const end = start + entry.packed;
    for await (const piece of entry.method === DEFLATED ? inflated(file.slice(start, end)) : slices(file, start, end)) {
      signal?.throwIfAborted();
      size += piece.length;
      if (size > entry.size) throw wrong();
      crc.add(piece);
      yield piece;
    }
  } catch (error) {
    // What the browser says about packed data that makes no sense.
    throw error instanceof TypeError ? wrong() : error;
  }
  signal?.throwIfAborted();
  if (size !== entry.size || crc.value !== entry.crc) throw wrong();
}

/** The browser hands over some 64 kB at a time, which can become a thousand times as much at once, but not more. */
function inflated(packed: Blob): ReadableStream<Uint8Array<ArrayBuffer>> {
  let inflate: DecompressionStream;
  try {
    inflate = new DecompressionStream('deflate-raw');
  } catch {
    throw new ZipError('This browser cannot open compressed ZIP files. Unpack the file and pack it again without compression, or use a newer browser.');
  }
  return packed.stream().pipeThrough(inflate);
}

/** For small things such as the project itself. */
export async function wholeContent(file: Blob, entry: ZipEntry, most: number, signal?: AbortSignal): Promise<Blob> {
  if (entry.size > most) throw new ZipError(`“${entry.name}” is too large.`);
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for await (const piece of contentOf(file, entry, signal)) parts.push(piece);
  return new Blob(parts);
}
