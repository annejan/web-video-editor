import type { ImportItem } from '../core/contracts';
import { isAbortError } from './errors';
import { handleFromItem, openFilePicker } from './file-access';

const VIDEO = ['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.ts', '.mts', '.m2ts', '.3gp', '.3g2'];
const AUDIO = ['.mp3', '.wav', '.ogg', '.oga', '.opus', '.flac', '.m4a', '.m4b', '.aac', '.mka', '.weba'];
const IMAGES = ['.png', '.jpg', '.jpeg', '.jfif', '.webp', '.avif', '.gif', '.bmp'];
/** Not media: whoever asked for the files takes these out. */
const SUBTITLES = ['.srt', '.vtt'];
const KNOWN = new Set([...VIDEO, ...AUDIO, ...IMAGES]);
const MAX_FOLDER_DEPTH = 8;

export async function pickFiles(): Promise<ImportItem[]> {
  const picker = openFilePicker();
  if (picker) {
    try {
      const handles = await picker({
        multiple: true,
        id: 'media',
        types: [{ description: 'Video, audio, pictures and subtitles', accept: { 'video/*': VIDEO, 'audio/*': AUDIO, 'image/*': IMAGES, 'text/vtt': SUBTITLES } }],
      });
      return await itemsFromHandles(handles);
    } catch (error) {
      if (isAbortError(error)) return [];
      // Blocked by a policy or an embedding page: use the plain file field.
    }
  }
  return pickWithInput();
}

function pickWithInput(): Promise<ImportItem[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = ['video/*', 'audio/*', 'image/*', ...KNOWN, ...SUBTITLES].join(',');
    input.style.display = 'none';
    const finish = (): void => {
      resolve([...(input.files ?? [])].map((file) => ({ file })));
      input.remove();
    };
    input.addEventListener('change', finish, { once: true });
    input.addEventListener('cancel', finish, { once: true });
    // Some browsers drop the event if the element is not in the document.
    document.body.append(input);
    input.click();
  });
}

/** The DataTransfer is emptied when the drop handler returns, so everything is taken from it before the first await. */
export function itemsFromDrop(dt: DataTransfer): Promise<ImportItem[]> {
  const sources = [...dt.items]
    .filter((item) => item.kind === 'file')
    .map((item) => ({
      handle: handleFromItem(item)?.catch(() => null) ?? null,
      entry: item.webkitGetAsEntry?.() ?? null,
      file: item.getAsFile(),
    }));
  if (sources.length === 0) return Promise.resolve([...dt.files].map((file) => ({ file })));
  return collectDropped(sources);
}

interface DropSource {
  handle: Promise<FileSystemHandle | null> | null;
  entry: FileSystemEntry | null;
  file: File | null;
}

async function collectDropped(sources: DropSource[]): Promise<ImportItem[]> {
  const items: ImportItem[] = [];
  for (const source of sources) {
    const handle = await source.handle;
    if (handle?.kind === 'file' && source.file) {
      items.push({ file: source.file, handle: handle as FileSystemFileHandle });
    } else if (handle?.kind === 'directory') {
      items.push(...(await fromDirectoryHandle(handle as FileSystemDirectoryHandle, 0)));
    } else if (source.entry?.isDirectory) {
      items.push(...(await fromDirectoryEntry(source.entry as FileSystemDirectoryEntry, 0)));
    } else if (source.file) {
      items.push({ file: source.file });
    }
  }
  return items;
}

async function itemsFromHandles(handles: FileSystemFileHandle[]): Promise<ImportItem[]> {
  const items = await Promise.all(handles.map(async (handle) => {
    try {
      return { file: await handle.getFile(), handle };
    } catch (error) {
      console.warn(`“${handle.name}” could not be opened.`, error);
      return null;
    }
  }));
  return items.filter((item) => item !== null);
}

/** A dropped folder also holds things that are not media; those are left out without complaint. */
const isKnownName = (name: string): boolean =>
  !name.startsWith('.') && KNOWN.has(name.slice(name.lastIndexOf('.')).toLowerCase());

const byName = (a: { name: string }, b: { name: string }): number =>
  a.name.localeCompare(b.name, undefined, { numeric: true });

async function fromDirectoryHandle(folder: FileSystemDirectoryHandle, depth: number): Promise<ImportItem[]> {
  const children: FileSystemHandle[] = [];
  for await (const child of folder.values()) children.push(child);
  const items: ImportItem[] = [];
  for (const child of children.sort(byName)) {
    if (child.kind === 'directory') {
      if (depth < MAX_FOLDER_DEPTH) items.push(...(await fromDirectoryHandle(child as FileSystemDirectoryHandle, depth + 1)));
    } else if (isKnownName(child.name)) {
      items.push(...(await itemsFromHandles([child as FileSystemFileHandle])));
    }
  }
  return items;
}

async function fromDirectoryEntry(folder: FileSystemDirectoryEntry, depth: number): Promise<ImportItem[]> {
  const reader = folder.createReader();
  const children: FileSystemEntry[] = [];
  for (;;) {
    // One call returns at most a hundred entries.
    const batch = await new Promise<FileSystemEntry[]>((resolve) => reader.readEntries(resolve, () => resolve([])));
    if (batch.length === 0) break;
    children.push(...batch);
  }
  const items: ImportItem[] = [];
  for (const child of children.sort(byName)) {
    if (child.isDirectory) {
      if (depth < MAX_FOLDER_DEPTH) items.push(...(await fromDirectoryEntry(child as FileSystemDirectoryEntry, depth + 1)));
    } else if (isKnownName(child.name)) {
      const file = await new Promise<File | null>((resolve) =>
        (child as FileSystemFileEntry).file(resolve, () => resolve(null)));
      if (file) items.push({ file });
    }
  }
  return items;
}
