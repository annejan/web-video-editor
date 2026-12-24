import { Crc32 } from './crc32';
import { centralHeader, endOfDirectory, type EntryFacts, localHeader } from './zip-format';

/** Where the bytes go. Places can be written again: a checksum is known only after the content has been read. */
export interface Sink {
  write(position: number, data: Uint8Array<ArrayBuffer>): Promise<void>;
}

export interface NewEntry {
  name: string;
  /** Milliseconds since 1970. */
  modified: number;
  content: Blob;
}

/** The content is not what it was when the archive was begun. */
export class SourceError extends Error {
  override name = 'SourceError';

  constructor(readonly index: number, cause?: unknown) {
    super('The file could not be read to the end.', { cause });
  }
}

/** One piece is read while the one before it is written, so this much is in memory twice. */
const CHUNK = 4 * 1024 * 1024;

/**
 * Writes an archive without compression, from the start to the end but for the checksums. Resolves to its size. It is
 * no archive before that: the directory comes last.
 */
export async function writeZip(
  sink: Sink, entries: readonly NewEntry[], signal: AbortSignal, onProgress: (index: number, bytes: number) => void,
): Promise<number> {
  const encoder = new TextEncoder();
  const facts: EntryFacts[] = [];
  let position = 0;
  const append = async (data: Uint8Array<ArrayBuffer>): Promise<void> => {
    await sink.write(position, data);
    position += data.length;
  };
  for (const [index, { name, modified, content }] of entries.entries()) {
    const entry: EntryFacts = { name: encoder.encode(name), size: content.size, crc: 0, offset: position, modified };
    onProgress(index, 0);
    await append(localHeader(entry));
    const crc = new Crc32();
    let done = 0;
    for await (const chunk of piecesOf(content, index)) {
      signal.throwIfAborted();
      crc.add(chunk);
      await append(chunk);
      done += chunk.length;
      onProgress(index, done);
    }
    signal.throwIfAborted();
    entry.crc = crc.value;
    await sink.write(entry.offset, localHeader(entry));
    facts.push(entry);
  }
  const directory = position;
  await append(joined(facts.map(centralHeader)));
  await append(endOfDirectory(facts.length, position - directory, directory));
  return position;
}

async function* piecesOf(content: Blob, index: number): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  const read = async (from: number): Promise<Uint8Array<ArrayBuffer>> => {
    const length = Math.min(CHUNK, content.size - from);
    try {
      const data = new Uint8Array(await content.slice(from, from + length).arrayBuffer());
      if (data.length === length) return data;
    } catch (error) {
      throw new SourceError(index, error);
    }
    throw new SourceError(index);
  };
  let next = read(0);
  for (let at = 0; at < content.size; at += CHUNK) {
    const piece = await next;
    if (at + CHUNK < content.size) {
      next = read(at + CHUNK);
      // Its failure is reported when its turn comes, or not at all when the writing has stopped by then.
      next.catch(() => {});
    }
    yield piece;
  }
}

function joined(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}
