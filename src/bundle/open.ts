import type { Asset, Id, Project } from '../core/types';
import { Delivery, findFile, freeStorage, hasRoom } from '../media';
import { formatBytes, isQuotaError, isUnreadable, MediaError } from '../media/errors';
import { type BundledFile, MAX_PROJECT_BYTES, readProject } from '../persist';
import { Crc32 } from './crc32';
import { safeName } from './names';
import { contentOf, slices, wholeContent } from './zip-content';
import { readDirectory, type ZipEntry, ZipError } from './zip-reader';

/** Reads what `save.ts` writes, also after somebody has unpacked it and packed it again with another program. */

export interface Bundle {
  archive: Blob;
  /** Checked, and just as it was saved. */
  project: Project;
  /** Where each asset's file is. One that was left out or taken away is not here. */
  members: ReadonlyMap<Id, ZipEntry>;
}

const PROJECT = /\.vidr\.json$/i;
/** macOS adds files of its own beside the real ones, with the same names. */
const IS_EXTRA = /(^|\/)(__MACOSX\/|\._)/;

/** Whether a file is meant to be opened this way. By its name only: what is in it is checked when it is opened. */
export const isBundle = (file: File): boolean => /\.zip$/i.test(file.name);

/** Finds the project and its files, and checks everything but the content of the files. */
export async function readBundle(archive: Blob): Promise<Bundle> {
  const entries = (await readDirectory(archive)).filter((e) => !e.name.endsWith('/') && !IS_EXTRA.test(e.name));
  const depth = (e: ZipEntry): number => e.name.split('/').length;
  const [first, second] = entries.filter((e) => PROJECT.test(e.name)).sort((a, b) => depth(a) - depth(b));
  if (!first) throw new ZipError('There is no project in this ZIP file. A project that was saved with all its files has a file in it whose name ends in .vidr.json.');
  if (second && depth(second) === depth(first)) throw new ZipError('There is more than one project in this ZIP file. Unpack it and open the one that you want.');
  const { project, files } = await readProject(await wholeContent(archive, first, MAX_PROJECT_BYTES));
  const folder = first.name.slice(0, first.name.lastIndexOf('/') + 1);
  const find = finderIn(entries, folder);
  const members = new Map<Id, ZipEntry>();
  for (const asset of Object.values(project.assets)) {
    // Without a list somebody has put a project file and its media together by hand.
    const entry = files.size === 0 ? find({ path: `media/${asset.name}`, size: asset.size }) : files.has(asset.id) && find(files.get(asset.id)!);
    if (entry) members.set(asset.id, entry);
  }
  return { archive, project, members };
}

/**
 * Finds files by name. Some programs lose the letters with accents, and write them in ways that cannot be told apart. Then
 * the rest of the name and the size have to do, if there is just one such file.
 */
function finderIn(entries: readonly ZipEntry[], folder: string): (file: BundledFile) => ZipEntry | null {
  const plain = (name: string): string => name.normalize('NFC');
  const skeleton = (name: string, size: number): string => `${size} ${plain(name).replace(/[^ -~]+/g, '?')}`;
  const byName = new Map(entries.map((e) => [plain(e.name), e]));
  const bySkeleton = new Map<string, ZipEntry | null>();
  for (const e of entries) bySkeleton.set(skeleton(e.name, e.size), bySkeleton.has(skeleton(e.name, e.size)) ? null : e);
  return ({ path, size }) => byName.get(plain(folder + path)) ?? bySkeleton.get(skeleton(folder + path, size)) ?? null;
}

export interface OpenProgress {
  phase: 'comparing' | 'copying';
  name: string;
  done: number;
  total: number;
}

export interface UnpackOptions {
  /** This very project is in this browser already, with the same content. */
  isHere: boolean;
  signal: AbortSignal;
  onProgress: (progress: OpenProgress) => void;
}

export interface Unpacked {
  /** Ready to be opened. Some of its assets may have other ids than in the bundle. */
  project: Project;
  /** Files that were copied from the bundle. */
  copied: number;
  /** Call when the project is open. */
  release: () => void;
}

interface Part {
  asset: Asset;
  entry: ZipEntry;
}

/**
 * Puts the files of a bundle into the browser's storage. Nothing that is there already is replaced: a file that is the
 * same is used from there, and one that differs, or cannot be compared, gets an id of its own beside it. When it fails or
 * is cancelled nothing is left behind.
 */
export async function unpackBundle(bundle: Bundle, options: UnpackOptions): Promise<Unpacked> {
  // Two tabs may open the same bundle. The second one waits, and then finds the files of the first one.
  if (!navigator.locks) return unpack(bundle, options);
  return navigator.locks.request('vidr-unpack', { signal: options.signal }, () => unpack(bundle, options));
}

async function unpack({ archive, project, members }: Bundle, options: UnpackOptions): Promise<Unpacked> {
  const { signal } = options;
  const parts = Object.values(project.assets).flatMap((asset): Part[] => (members.has(asset.id) ? [{ asset, entry: members.get(asset.id)! }] : []));
  const { fresh, renamed } = await compare(parts, options);
  const total = fresh.reduce((sum, { entry }) => sum + entry.size, 0);
  if (!(await hasRoom(total))) {
    const free = await freeStorage();
    throw new ZipError(`There is not enough room: the files take ${formatBytes(total)}${free === null ? '' : ` and this browser can store ${formatBytes(free)} more`}. ${WAY_OUT}`);
  }
  const delivery = new Delivery();
  try {
    let done = 0;
    for (const { asset, entry } of fresh) {
      const content = reported(contentOf(archive, entry, signal), (bytes) => options.onProgress({ phase: 'copying', name: asset.name, done: done + bytes, total }));
      await delivery.add({ ...asset, id: renamed.get(asset.id) ?? asset.id }, entry.size, content);
      done += entry.size;
    }
    signal.throwIfAborted();
    await delivery.complete();
  } catch (error) {
    await delivery.abandon();
    throw explained(error, total);
  }
  return { project: withAssetIds(project, renamed), copied: fresh.length, release: () => delivery.release() };
}

const UNPACK = 'unpack the ZIP file yourself, open the project file that is in it, and choose Find files.';
const WAY_OUT = `Make room, or ${UNPACK}`;

function explained(error: unknown, total: number): unknown {
  if (isQuotaError(error)) return new ZipError(`The disk is full, or the browser does not allow more: the files take ${formatBytes(total)}. ${WAY_OUT}`, { cause: error });
  if (isUnreadable(error)) return new ZipError('The ZIP file can no longer be read. It may have been moved, changed or deleted.', { cause: error });
  if (error instanceof MediaError) return new ZipError(`${error.message} You can also ${UNPACK}`, { cause: error });
  return error;
}

/**
 * Decides for each file whether the one that is here will do, and under which id a new one is stored. A project that is
 * here already goes on with its own files. What it has lost comes back under the same id, and what was changed on the disk
 * since then is compared like the files of any other project.
 */
async function compare(parts: readonly Part[], { isHere, signal, onProgress }: UnpackOptions): Promise<{ fresh: Part[]; renamed: Map<Id, Id> }> {
  const fresh: Part[] = [];
  const renamed = new Map<Id, Id>();
  const found = await Promise.all(parts.map(async (part) => ({ part, here: await findFile(part.asset.id) })));
  const open = found.filter(({ part: { entry }, here: { file, waiting, changed } }) =>
    !(isHere && (waiting || (file && !changed && file.size === entry.size))));
  const comparable = ({ part, here }: typeof found[number]): boolean => here.stored && here.file?.size === part.entry.size;
  const total = open.reduce((sum, item) => sum + (comparable(item) ? item.part.entry.size : 0), 0);
  let done = 0;
  for (const item of open) {
    signal.throwIfAborted();
    const { part, here: { file, known } } = item;
    const { asset, entry } = part;
    const before = done;
    if (file && comparable(item)) {
      done += entry.size;
      if (await checksum(file, signal, (bytes) => onProgress({ phase: 'comparing', name: asset.name, done: before + bytes, total })) === entry.crc) continue;
    }
    fresh.push(part);
    const lost = isHere && !file;
    if ((known && !lost) || !/^[\w-]{1,100}$/.test(asset.id)) renamed.set(asset.id, crypto.randomUUID());
  }
  return { fresh, renamed };
}

/** Null when the file cannot be read to its end. */
async function checksum(file: Blob, signal: AbortSignal, onBytes: (bytes: number) => void): Promise<number | null> {
  const crc = new Crc32();
  let bytes = 0;
  try {
    for await (const piece of slices(file)) {
      signal.throwIfAborted();
      crc.add(piece);
      onBytes(bytes += piece.length);
    }
    return crc.value;
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}

async function* reported(content: AsyncIterable<Uint8Array<ArrayBuffer>>, onBytes: (bytes: number) => void): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  let bytes = 0;
  onBytes(0);
  for await (const piece of content) {
    yield piece;
    onBytes(bytes += piece.length);
  }
}

/** The same project with other ids for some of its assets. */
export function withAssetIds(project: Project, ids: ReadonlyMap<Id, Id>): Project {
  if (ids.size === 0) return project;
  const now = (id: Id): Id => ids.get(id) ?? id;
  return {
    ...project,
    assets: Object.fromEntries(Object.values(project.assets).map((a) => [now(a.id), { ...a, id: now(a.id) }])),
    tracks: project.tracks.map((t) => ({ ...t, clips: t.clips.map((c) => (c.kind === 'media' ? { ...c, assetId: now(c.assetId) } : c)) })),
  };
}
