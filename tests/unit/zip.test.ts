import { randomBytes } from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { Crc32 } from '../../src/bundle/crc32';
import { contentOf, wholeContent } from '../../src/bundle/zip-content';
import { centralHeader, endOfDirectory, localHeader } from '../../src/bundle/zip-format';
import { readDirectory } from '../../src/bundle/zip-reader';
import { SourceError, writeZip } from '../../src/bundle/zip-writer';
import { made, type MadeEntry, MemorySink, zipped } from './zip-files';

const text = async (archive: Uint8Array<ArrayBuffer>, name: string): Promise<string> => {
  const file = new Blob([archive]);
  const entry = (await readDirectory(file)).find((e) => e.name === name)!;
  return (await wholeContent(file, entry, 1e9)).text();
};
const list = async (archive: Uint8Array<ArrayBuffer>) => (await readDirectory(new Blob([archive]))).map((e) => e.name);

/** Reads everything that is in it. */
async function readAll(archive: Uint8Array<ArrayBuffer>): Promise<number> {
  const file = new Blob([archive]);
  let bytes = 0;
  for (const entry of await readDirectory(file)) for await (const piece of contentOf(file, entry)) bytes += piece.length;
  return bytes;
}

describe('the checksum', () => {
  it('is that of zlib, wherever the pieces begin and end', () => {
    const data = new Uint8Array(new ArrayBuffer(70_000));
    data.set(randomBytes(data.length));
    for (const [from, to] of [[0, 0], [0, 1], [1, 3], [3, 4], [1, 18], [2, 70_000], [0, 65_536], [5, 40_003]] as const) {
      const part = data.subarray(from, to);
      for (const cut of [0, 1, 2, 7, 16, 33]) {
        const crc = new Crc32();
        crc.add(part.subarray(0, cut));
        crc.add(part.subarray(cut));
        expect(crc.value).toBe(crc32(part));
      }
    }
  });
});

describe('writing', () => {
  it('gives back what was put in, by name', async () => {
    const large = new Uint8Array(new ArrayBuffer(9_000_001));
    large.set(randomBytes(large.length));
    const archive = await zipped({ 'a.vidr.json': '{}', 'media/leer.txt': '', 'media/Café 東京 🎬.mp4': 'film', 'media/large.bin': large });
    expect(await list(archive)).toEqual(['a.vidr.json', 'media/leer.txt', 'media/Café 東京 🎬.mp4', 'media/large.bin']);
    expect(await text(archive, 'media/Café 東京 🎬.mp4')).toBe('film');
    const file = new Blob([archive]);
    const back = await wholeContent(file, (await readDirectory(file)).at(-1)!, 1e9);
    expect(Buffer.compare(Buffer.from(await back.arrayBuffer()), large)).toBe(0);
  });

  it('writes nothing twice that it does not need to, and stops when told to', async () => {
    const sink = new MemorySink();
    const stop = new AbortController();
    const content = new Blob([new Uint8Array(12_000_000)]);
    const work = writeZip(sink, [{ name: 'a', modified: 0, content }], stop.signal, (_, bytes) => { if (bytes > 0) stop.abort(); });
    await expect(work).rejects.toThrow(expect.objectContaining({ name: 'AbortError' }));
    expect(sink.bytes.length).toBeLessThan(9_000_000);
    await expect(readDirectory(new Blob([sink.bytes]))).rejects.toThrow('cut short');
  });

  it('says which file could not be read to its end', async () => {
    const shrunk = { size: 10, slice: () => new Blob(['short']) } as unknown as Blob;
    const work = writeZip(new MemorySink(), [{ name: 'a', modified: 0, content: new Blob(['a']) }, { name: 'b', modified: 0, content: shrunk }], new AbortController().signal, () => {});
    await expect(work).rejects.toThrow(expect.objectContaining({ index: 1 }));
    await expect(work).rejects.toBeInstanceOf(SourceError);
  });

  it('uses ZIP64 fields for what does not fit, and only then', () => {
    const name = new TextEncoder().encode('x');
    const facts = { name, crc: 1, modified: NaN, size: 5, offset: 6 };
    const large = 2 ** 33 + 1;
    expect(localHeader(facts).length).toBe(31);
    expect(centralHeader(facts).length).toBe(47);
    expect(endOfDirectory(1, 2, 3).length).toBe(22);
    const sizes = new DataView(localHeader({ ...facts, size: large }).buffer);
    expect([sizes.getUint32(18, true), sizes.getUint32(22, true), sizes.getUint16(31, true), sizes.getBigUint64(35, true)]).toEqual([0xffffffff, 0xffffffff, 1, BigInt(large)]);
    const place = new DataView(centralHeader({ ...facts, offset: large }).buffer);
    expect([place.getUint32(24, true), place.getUint32(42, true), place.getUint16(49, true), place.getBigUint64(51, true)]).toEqual([5, 0xffffffff, 8, BigInt(large)]);
    expect(endOfDirectory(65_535, 2, 3).length).toBe(98);
    expect(endOfDirectory(1, 2, large).length).toBe(98);
  });

  it('reads back more files than fit in the old fields', async () => {
    const many = Object.fromEntries(Array.from({ length: 70_000 }, (_, i) => [`${i}`, '']));
    const entries = Object.keys(many).map((name) => ({ name, modified: 0, content: new Blob([]) }));
    const parts = new Map<number, Uint8Array<ArrayBuffer>>();
    await writeZip({ write: async (at, data) => { parts.set(at, data); } }, entries, new AbortController().signal, () => {});
    expect((await readDirectory(new Blob([...parts.values()]))).length).toBe(70_000);
  });
});

describe('reading archives of other programs', () => {
  it('takes deflate, sizes after the content, folders and a comment', async () => {
    const long = 'the same again and again '.repeat(5000);
    const archive = made([
      { name: 'media/' }, { name: 'media/a.txt', content: long, method: 8 }, { name: 'media/b.txt', content: long, method: 8, later: true },
      { name: 'c', content: 'stored', later: true },
    ], { comment: 'PK\u0005\u0006 made by hand' });
    expect(await list(archive)).toEqual(['media/', 'media/a.txt', 'media/b.txt', 'c']);
    expect(await text(archive, 'media/a.txt')).toBe(long);
    expect(await text(archive, 'media/b.txt')).toBe(long);
    expect(await text(archive, 'c')).toBe('stored');
  });

  it('reads names with and without the mark for UTF-8, and folders after Windows', async () => {
    const old = Buffer.concat([Buffer.from('caf'), Buffer.from([0x82]), Buffer.from('.mp4')]);
    expect(await list(made([{ name: 'é.mp4', flags: 0x800 }, { name: 'è.mp4' }, { name: old }, { name: 'media\\x.mp4' }])))
      .toEqual(['é.mp4', 'è.mp4', 'caf\ue082.mp4', 'media/x.mp4']);
  });
});

describe('archives that are damaged or mean harm', () => {
  const refuses = (what: string, archive: () => Uint8Array<ArrayBuffer> | Promise<Uint8Array<ArrayBuffer>>, message: RegExp) =>
    it(what, async () => { await expect(readAll(await archive())).rejects.toThrow(expect.objectContaining({ name: 'ZipError', message: expect.stringMatching(message) })); });
  const one = (says: MadeEntry['says'], more: Partial<MadeEntry> = {}) => () => made([{ name: 'a', content: 'content', says, ...more }, { name: 'b', content: 'other' }]);

  refuses('something else', () => new TextEncoder().encode('this is just some text, not an archive at all'), /not a ZIP file/);
  refuses('nothing', () => new Uint8Array(0), /not a ZIP file/);
  for (const share of [0.3, 0.9, 0.999]) {
    refuses(`cut short to ${share}`, async () => {
      const whole = await zipped({ a: 'x'.repeat(1000), b: 'y'.repeat(1000) });
      return whole.slice(0, Math.floor(whole.length * share));
    }, /cut short/);
  }
  refuses('a piece missing in the middle', async () => {
    const whole = await zipped({ a: 'x'.repeat(1000), b: 'y'.repeat(1000) });
    return new Uint8Array(Buffer.concat([whole.slice(0, 500), whole.slice(700)]));
  }, /not where it should be/);
  refuses('a flipped bit in the content', async () => {
    const whole = await zipped({ a: 'x'.repeat(1000) });
    whole[500]! ^= 1;
    return whole;
  }, /not what was put in/);
  refuses('a wrong checksum', one({ crc: 1 }), /not what was put in/);
  refuses('a wrong checksum of packed content', one({ crc: 1 }, { method: 8 }), /not what was put in/);
  refuses('a stored size that differs from the real one', one({ size: 6 }), /size of “a” is wrong/);
  refuses('a size too large', one({ size: 700, packed: 700 }), /does not fit/);
  refuses('packed content that is longer than it says', one({ size: 3 }, { method: 8 }), /not what was put in/);
  refuses('packed content that is shorter than it says', one({ size: 300 }, { method: 8 }), /not what was put in/);
  refuses('packed content that is no such thing', () => made([{ name: 'a', content: '\u0007 nonsense', method: 8, raw: true }]), /not what was put in/);
  refuses('a size that no packing can reach', one({ size: 1e9 }, { method: 8 }), /size of “a” is wrong/);
  refuses('headers that contradict each other', one({ localName: 'z' }), /do not agree/);
  refuses('headers with other sizes', one({ localSize: 2 }), /do not agree/);
  refuses('entries that overlap', () => {
    const inner = made([{ name: 'a', content: 'x'.repeat(100) }]);
    return made([{ name: 'a', content: Buffer.from(inner).toString('latin1').slice(0, 131) }, { name: 'a2', content: 'x'.repeat(100), says: { offset: 5 } }]);
  }, /does not fit/);
  refuses('two entries with the same bytes', () => made([{ name: 'a', content: 'xyz' }, { name: 'b', content: 'xyz', says: { offset: 0 } }]), /does not fit/);
  refuses('an entry behind the list', one({ offset: 5000 }), /does not fit/);
  for (const name of ['../evil', 'a/../../evil', '/etc/passwd', 'C:\\evil', '..\\evil', 'a\0b', '']) {
    refuses(`the name ${JSON.stringify(name)}`, () => made([{ name }]), /not safe/);
  }
  refuses('the same name twice', () => made([{ name: 'a' }, { name: 'a' }]), /two files with the name/);
  refuses('a password', one({}, { flags: 1 }), /password/);
  refuses('another kind of packing', one({}, { method: 12 }), /packed in a way/);
  refuses('fewer entries than it says', () => made([{ name: 'a' }], { count: 2 }), /not where|incomplete/);
  refuses('more entries than it says', () => made([{ name: 'a' }, { name: 'b' }], { count: 1 }), /cannot be read/);
  refuses('a list somewhere else', () => made([{ name: 'a' }], { offset: 3 }), /not where it should be/);
  refuses('part of a divided archive', () => {
    const archive = made([{ name: 'a' }]);
    archive[archive.length - 18] = 1;
    return archive;
  }, /divided/);

  it('refuses a million entries without looking at them', async () => {
    const list = new Uint8Array(46_000_000);
    const file = new Blob([list, endOfDirectory(1_000_000, list.length, 0)]);
    const started = performance.now();
    await expect(readDirectory(file)).rejects.toThrow('too many files');
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('never fails in another way, whatever byte is changed', async () => {
    const whole = await zipped({ 'a.txt': 'some content', 'b/c.txt': 'more of it' });
    const packed = made([{ name: 'a.txt', content: 'some content '.repeat(20), method: 8 }, { name: 'b', content: 'x', later: true }]);
    for (const archive of [whole, packed]) {
      for (let at = 0; at < archive.length; at++) {
        for (const value of [0, 0xff, archive[at]! ^ 0x10]) {
          const changed = archive.slice();
          changed[at] = value;
          await readAll(changed).catch((error: unknown) => expect(error).toMatchObject({ name: 'ZipError' }));
        }
      }
    }
  });

  it('stops as soon as there is more than it says', async () => {
    const zeros = deflateRawSync(Buffer.alloc(50_000_000));
    // Hand-made, because the honest helper would count along.
    const archive = Buffer.from(made([{ name: 'bomb', content: 'y'.repeat(zeros.length) }]));
    zeros.copy(archive, 34);
    archive.writeUInt16LE(8, 8);
    const central = archive.length - 22 - 50;
    archive.writeUInt16LE(8, central + 10);
    for (const at of [22, central + 24]) archive.writeUInt32LE(1000, at);
    const file = new Blob([archive]);
    const [entry] = await readDirectory(file);
    let bytes = 0;
    await expect((async () => { for await (const piece of contentOf(file, entry!)) bytes += piece.length; })()).rejects.toThrow('not what was put in');
    expect(bytes).toBeLessThanOrEqual(1000);
  });
});
