import type { Asset, Id, Project } from '../core/types';
import { assetOfFile, findFile } from '../media';
import { formatBytes } from '../media/errors';
import { toFile } from '../persist';
import { MAX_ENTRIES, ZipError } from './zip-reader';
import { safeName, safeNames } from './names';
import { openTarget, type Target } from './target';
import { SourceError, writeZip } from './zip-writer';

/** One ZIP file with the project and the files that it uses. */

const FOLDER = 'media';

/** What can be done with an asset's file. `changed`: it goes in, but it is not what it was when it was imported. */
export type FileState = 'ready' | 'changed' | 'waiting' | 'missing';

export interface CheckedFile {
  asset: Asset;
  state: FileState;
  /** Bytes; 0 when it cannot be read. */
  size: number;
}

export const usedAssets = (project: Project): Set<Id> =>
  new Set(project.tracks.flatMap((t) => t.clips.flatMap((c) => (c.kind === 'media' ? [c.assetId] : []))));

/** The project without the files that are not on the timeline. */
export function withoutUnused(project: Project): Project {
  const used = usedAssets(project);
  const assets = Object.fromEntries(Object.entries(project.assets).filter(([id]) => used.has(id)));
  return Object.keys(assets).length === Object.keys(project.assets).length ? project : { ...project, assets };
}

/** Whether the files can be read now. */
export const checkFiles = (project: Project): Promise<CheckedFile[]> =>
  Promise.all(Object.values(project.assets).map(async (asset) => {
    const { file, waiting, changed } = await findFile(asset.id);
    if (file) return { asset, state: changed ? 'changed' : 'ready', size: file.size };
    return { asset, state: waiting ? 'waiting' : 'missing', size: 0 };
  }));

export const bundleName = (project: Project): string => `${safeName(project.name || 'project')}.vidr.zip`;

export interface SaveProgress {
  /** The file that is being written. */
  name: string;
  done: number;
  total: number;
}

export interface SaveRequest {
  project: Project;
  /** Assets that the user agreed to leave out, because their files cannot be read. */
  without: ReadonlySet<Id>;
  /** Null: the archive is made in the browser's storage and handed back. */
  chosen: FileSystemFileHandle | null;
  /** Assets whose files `chosen` must not be: writing over one would destroy the original. */
  inUse: readonly Id[];
  signal: AbortSignal;
  onProgress: (progress: SaveProgress) => void;
}

/**
 * Writes the archive. The project stays as it is now, whatever is edited meanwhile. When it fails or is cancelled there
 * is nothing left of it. `file` is null when it went to `chosen`.
 */
export async function saveBundle(request: SaveRequest): Promise<{ file: File | null; bytes: number }> {
  const { chosen, inUse } = request;
  if (chosen && await assetOfFile(inUse, chosen) !== null) {
    throw new ZipError(`“${chosen.name}” is a file that this project uses, so nothing was written to it. If the browser emptied it when you agreed to replace it, put it back from another copy.`);
  }
  let target: Target | null = null;
  try {
    target = await openTarget(chosen);
    const bytes = await write(target, request);
    return { file: await target.finish(bundleName(request.project)), bytes };
  } catch (error) {
    await target?.discard();
    throw error;
  }
}

async function write(target: Target, { project, without, signal, onProgress }: SaveRequest): Promise<number> {
  const assets = Object.values(project.assets).filter((a) => !without.has(a.id));
  if (assets.length >= MAX_ENTRIES) throw new ZipError('There are too many files in this project for one file.');
  const files: File[] = [];
  for (const asset of assets) {
    signal.throwIfAborted();
    const { file } = await findFile(asset.id);
    if (!file) throw new ZipError(`“${asset.name}” can no longer be read. Nothing was saved.`);
    files.push(file);
  }
  const names = safeNames(assets.map((a) => a.name)).map((name) => `${FOLDER}/${name}`);
  const list = Object.fromEntries(assets.map((a, i) => [a.id, { path: names[i]!, size: files[i]!.size }]));
  const content = toFile(project, list);
  // The project comes first, so that a program that lists the archive shows it on top.
  const entries = [
    { name: `${safeName(project.name || 'project')}.vidr.json`, modified: Date.now(), content },
    ...files.map((file, i) => ({ name: names[i]!, modified: file.lastModified, content: file })),
  ];
  const before: number[] = [];
  const total = entries.reduce((sum, entry) => {
    before.push(sum);
    return sum + entry.content.size;
  }, 0);
  if (!(await target.fits(total))) {
    throw new ZipError(`This is too large for this browser. The file takes ${formatBytes(total)}, and the browser has to make it in its own storage first, which has no room for that. `
      + 'Free some space, or use Chrome or Edge, which write it straight to the disk: there it can have any size.');
  }
  try {
    return await writeZip(target, entries, signal, (index, bytes) =>
      onProgress({ name: assets[index - 1]?.name ?? project.name, done: before[index]! + bytes, total }));
  } catch (error) {
    if (!(error instanceof SourceError)) throw error;
    const name = assets[error.index - 1]?.name ?? project.name;
    throw new ZipError(`“${name}” could not be read to the end. It may have been changed, moved or deleted. Nothing was saved.`, { cause: error });
  }
}
