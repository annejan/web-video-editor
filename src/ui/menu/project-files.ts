import { ops } from '../../core/ops';
import { store } from '../../core/store';
import type { Id, Project } from '../../core/types';
import { media } from '../../media';
import { fromFile, openProject, toFile } from '../../persist';
import { attempt, isAbort, toast, ui } from '../components/ui-state';
import { clipPlayer, player } from '../services';

/** New, open and save: everything that replaces or writes the whole project. */

const handles = new Map<Id, FileSystemFileHandle>();

const FILE_TYPES = [{ description: 'vidr project', accept: { 'application/json': ['.json'] as `.${string}`[] } }];

interface PickerWindow {
  showSaveFilePicker?: (o: { suggestedName?: string; types?: typeof FILE_TYPES }) => Promise<FileSystemFileHandle>;
}

export function load(project: Project): void {
  player.pause();
  clipPlayer.pause();
  store.load(project);
  store.set({ playhead: 0, selection: [], clipMonitor: { assetId: null, in: null, out: null }, activeMonitor: 'project' });
  ui.set({ range: { in: null, out: null }, binSelection: [] });
  attempt('Some media could not be opened again.', () => media.restore(Object.values(project.assets)));
}

/** The current project is already in the browser's storage, so nothing is lost. */
export const newProject = (): void => load(ops.createProject());

export const openStored = (id: Id): void => attempt('The project could not be opened.', async () => {
  const project = await openProject(id);
  if (!project) throw new Error('It is no longer in this browser’s storage.');
  load(project);
});

export function openFromFile(): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) openProjectFile(file);
  });
  input.click();
}

export const openProjectFile = (file: File): void => attempt(`${file.name} could not be opened.`, async () => {
  const project = await fromFile(file);
  load(project);
  toast(`Opened ${project.name}.`);
});

export const isProjectFile = (file: File): boolean => /\.vidr\.json$/i.test(file.name);

export function download(file: File): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Asks for a place the first time and writes to the same file after that. */
export function saveToFile(askAgain = false): void {
  const { project } = store.getState();
  const file = toFile(project);
  const picker = (window as PickerWindow).showSaveFilePicker;
  if (!picker) {
    download(file);
    return;
  }
  attempt('The project could not be saved.', async () => {
    const handle = (!askAgain && handles.get(project.id)) || await picker.call(window, { suggestedName: file.name, types: FILE_TYPES });
    try {
      const out = await handle.createWritable();
      await out.write(file);
      await out.close();
    } catch (error) {
      // The file may have been moved or access withdrawn: ask for a place next time.
      handles.delete(project.id);
      if (!isAbort(error)) throw error;
      return;
    }
    handles.set(project.id, handle);
    toast(`Saved to ${handle.name}.`);
  });
}
