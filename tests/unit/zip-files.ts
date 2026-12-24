import { crc32, deflateRawSync } from 'node:zlib';
import { type NewEntry, writeZip } from '../../src/bundle/zip-writer';

/** Keeps what is written in memory, and checks that nothing is left open between the pieces. */
export class MemorySink {
  bytes = new Uint8Array(0);

  async write(position: number, data: Uint8Array): Promise<void> {
    if (position > this.bytes.length) throw new Error('A hole in the file');
    const size = Math.max(this.bytes.length, position + data.length);
    const all = new Uint8Array(size);
    all.set(this.bytes);
    all.set(data, position);
    this.bytes = all;
  }
}

export async function zipped(files: Record<string, string | Uint8Array<ArrayBuffer>>, modified = Date.UTC(2026, 11, 24, 12, 0, 1)): Promise<Uint8Array<ArrayBuffer>> {
  const sink = new MemorySink();
  const entries = Object.entries(files).map(([name, content]): NewEntry => ({ name, modified, content: new Blob([content]) }));
  const size = await writeZip(sink, entries, new AbortController().signal, () => {});
  if (size !== sink.bytes.length) throw new Error(`Said ${size}, wrote ${sink.bytes.length}`);
  return sink.bytes;
}

export interface MadeEntry {
  name: string | Uint8Array;
  content?: string;
  flags?: number;
  method?: number;
  /** The content is not packed, whatever `method` says. */
  raw?: boolean;
  /** What the headers say in place of the truth. */
  says?: { size?: number; packed?: number; crc?: number; offset?: number; localName?: string; localSize?: number };
  later?: boolean;
}

/** An archive as another program could have made it, or somebody who means harm. */
export function made(entries: MadeEntry[], end: { count?: number; offset?: number; comment?: string; before?: Buffer } = {}): Uint8Array<ArrayBuffer> {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let at = 0;
  const push = (...data: Buffer[]): void => {
    for (const d of data) {
      parts.push(d);
      at += d.length;
    }
  };
  if (end.before) push(end.before);
  for (const { name, content = '', flags = 0, method = 0, raw = false, says = {}, later = false } of entries) {
    const bytes = Buffer.from(name);
    const real = Buffer.from(content);
    const packed = method === 8 && !raw ? deflateRawSync(real) : real;
    const facts = { crc: says.crc ?? crc32(real), packed: says.packed ?? packed.length, size: says.size ?? real.length };
    const offset = says.offset ?? at;
    const bits = flags | (later ? 8 : 0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(bits, 6);
    local.writeUInt16LE(method, 8);
    if (!later) {
      local.writeUInt32LE(facts.crc, 14);
      local.writeUInt32LE(facts.packed, 18);
      local.writeUInt32LE(says.localSize ?? facts.size, 22);
    }
    const localName = says.localName === undefined ? bytes : Buffer.from(says.localName);
    local.writeUInt16LE(localName.length, 26);
    push(local, localName, packed);
    if (later) {
      const after = Buffer.alloc(16);
      after.writeUInt32LE(0x08074b50, 0);
      after.writeUInt32LE(facts.crc, 4);
      after.writeUInt32LE(facts.packed, 8);
      after.writeUInt32LE(facts.size, 12);
      push(after);
    }
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(bits, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(facts.crc, 16);
    central.writeUInt32LE(facts.packed, 20);
    central.writeUInt32LE(facts.size, 24);
    central.writeUInt16LE(bytes.length, 28);
    central.writeUInt32LE(offset, 42);
    directory.push(central, bytes);
  }
  const start = at;
  push(...directory);
  const comment = Buffer.from(end.comment ?? '');
  const last = Buffer.alloc(22);
  last.writeUInt32LE(0x06054b50, 0);
  last.writeUInt16LE(end.count ?? entries.length, 8);
  last.writeUInt16LE(end.count ?? entries.length, 10);
  last.writeUInt32LE(at - start, 12);
  last.writeUInt32LE(end.offset ?? start, 16);
  last.writeUInt16LE(comment.length, 20);
  push(last, comment);
  return new Uint8Array(Buffer.concat(parts));
}
