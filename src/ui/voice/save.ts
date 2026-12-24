import { store } from '../../core/store';
import type { Asset, Id, Project } from '../../core/types';
import { media } from '../../media';
import { readStored, writeStored } from '../components/stored';
import { attempt, isAbort, openDialog, toast } from '../components/ui-state';
import { download } from '../components/download';

/** Recordings exist only in this browser, so the user has to be able to take them out of it. */

interface FolderWindow {
  showDirectoryPicker?: (o: { mode: 'readwrite'; id?: string }) => Promise<FileSystemDirectoryHandle>;
}

const SAVED = 'recordings.saved';
/** More are not remembered; the oldest go first. */
const MOST = 500;

const isList = (value: unknown): boolean => Array.isArray(value) && value.every((id) => typeof id === 'string');
const savedIds = (): Id[] => readStored<Id[]>(SAVED, [], isList);

export const recordingsOf = (project: Project): Asset[] =>
  Object.values(project.assets).filter((a) => a.recorded && media.status(a.id) === 'ready');

export const unsavedRecordings = (project: Project): Asset[] => {
  const saved = new Set(savedIds());
  return recordingsOf(project).filter((a) => !saved.has(a.id));
};

const plural = (n: number) => (n === 1 ? 'The recording was' : `${n} recordings were`);

/** Call from a click. One goes where the browser puts downloads, several go into a folder that the user chooses. */
export const saveRecordings = (assets: Asset[] = recordingsOf(store.getState().project)): void =>
  attempt('The recordings could not be saved.', async () => {
    if (assets.length === 0) return;
    const picker = (window as FolderWindow).showDirectoryPicker;
    let place = '';
    if (assets.length > 1 && picker) {
      const folder = await picker.call(window, { mode: 'readwrite', id: 'recordings' }).catch((error: unknown) => {
        if (isAbort(error)) return null;
        throw error;
      });
      if (!folder) return;
      for (const asset of assets) await writeTo(folder, asset);
      place = ` in ${folder.name}`;
    } else {
      for (const asset of assets) {
        download(await fileFor(asset));
        // A browser may take downloads in the same moment for one.
        if (assets.length > 1) await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }
    markSaved(assets);
    toast(`${plural(assets.length)} saved${place}. On another computer, open the project file and choose Find files.`);
  });

/** These are somewhere else than in this browser now, so nobody has to be reminded of them. */
export const markSaved = (assets: readonly Asset[]): void =>
  writeStored(SAVED, [...new Set([...savedIds(), ...assets.map((a) => a.id)])].slice(-MOST));

async function fileFor(asset: Asset): Promise<File> {
  const file = await media.file(asset.id);
  if (!file) throw new Error(`${asset.name} is missing.`);
  // The name by which the project will look for it.
  return new File([file], asset.name, { type: asset.mime });
}

async function writeTo(folder: FileSystemDirectoryHandle, asset: Asset): Promise<void> {
  const file = await fileFor(asset);
  const out = await (await folder.getFileHandle(asset.name, { create: true })).createWritable();
  await file.stream().pipeTo(out);
}

/** A project file does not contain the sound, and for recordings nobody would know where else it is. */
export function remindOfRecordings(project: Project): void {
  const unsaved = unsavedRecordings(project);
  if (unsaved.length === 0) return;
  toast(
    `The project file does not contain ${unsaved.length === 1 ? 'the voice-over' : 'the voice-overs'}. To open the project on another computer, or for safekeeping, save it with all its files.`,
    'info', undefined, { label: 'Save with all files…', run: () => openDialog('bundle') },
  );
}
