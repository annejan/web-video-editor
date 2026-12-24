import { isBundle } from '../../bundle';
import { newId } from '../../core/factory';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import type { Id, Project } from '../../core/types';
import { expectUnpacked, media } from '../../media';
import {
  claimProject, DamagedProjectError, openProject, ProjectBusyError, readProject, releaseProject, sameProject, storedFile, toFile, unsavedProjects,
} from '../../persist';
import { download } from '../components/download';
import { openBundle } from '../bundle/open';
import { attempt, isAbort, toast, toastError, ui } from '../components/ui-state';
import { isWorking } from '../components/working';
import { clipPlayer, player } from '../services';
import { recorder } from '../voice/recorder';
import { remindOfRecordings } from '../voice/save';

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

/** Goes on to another project. Asks first when the open one could not be stored; otherwise nothing is lost. */
export function leaving(go: () => void): void {
  if (recorder.busy) {
    toast('Stop the recording first.', 'error');
    return;
  }
  const { project } = store.getState();
  if (!unsavedProjects.get().some((p) => p.id === project.id)) {
    go();
    return;
  }
  ui.set({
    question: {
      title: 'Your work is not saved',
      text: `This browser could not store the latest changes to “${project.name}”. They are lost when this window closes, unless you save them to a file.`,
      answers: [{ label: 'Save to file…', run: saveToFile }, { label: 'Go on without saving', run: go }],
    },
  });
}

export const newProject = (): void => leaving(() => load(ops.createProject()));

export const openStored = (id: Id): void => leaving(() => attempt('The project could not be opened.', async () => {
  if (!(await claimProject(id))) throw new ProjectBusyError();
  try {
    const project = await openProject(id);
    if (!project) throw new Error('It is no longer in this browser’s storage.');
    load(project);
  } catch (error) {
    releaseProject(id);
    if (!(error instanceof DamagedProjectError)) throw error;
    reportDamaged(error);
  }
}));

/** Nobody can repair it here, but what is stored is not lost. */
export function reportDamaged(error: DamagedProjectError): void {
  const { id, name } = error.project;
  toastError(`${name} could not be opened. It is still stored in this browser.`, error, {
    label: 'Save its data to a file',
    run: () => attempt('The project could not be read.', async () => {
      const file = await storedFile(id);
      if (file) download(file);
    }),
  });
}

export function openFromFile(): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json,.zip,application/zip';
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) openProjectFile(file);
  });
  input.click();
}

export function openProjectFile(file: File): void {
  if (isWorking()) return;
  if (isBundle(file)) openBundle(file);
  else openPlainFile(file);
}

const openPlainFile = (file: File): void => attempt(`${file.name} could not be opened.`, async () => {
  const { project, files } = await readProject(file);
  expectUnpacked(files);
  leaving(() => attempt(`${file.name} could not be opened.`, async () => {
    if (isOpen(project)) toast(`${project.name} is open already.`);
    else await enter(project);
  }));
});

export function isOpen(project: Project): boolean {
  const open = store.getState().project;
  return open.id === project.id && sameProject(open, project);
}

/** Opens a project that came from a file. */
export async function enter(project: Project): Promise<void> {
  const known = await knownVersion(project.id);
  // The browser may have a newer version, or another tab may have it open. Saving must not replace that one.
  if ((known === null || (known && sameProject(known, project))) && await claimProject(project.id)) {
    load(project);
    toast(`Opened ${project.name}.`);
    return;
  }
  load({ ...project, id: newId(), name: `${project.name.replace(COPY, '')}${COPY}` });
  toast(`Opened ${project.name} as a copy, because this browser has another version of it. Both are under Open project.`);
}

const COPY = ' (from file)';

/** This browser's version of a project; null if there is none, undefined if it cannot be read. */
export async function knownVersion(id: Id): Promise<Project | null | undefined> {
  const { project } = store.getState();
  if (project.id === id) return project;
  try {
    return await openProject(id);
  } catch (error) {
    // Without storage there is nothing to replace.
    return error instanceof DamagedProjectError ? undefined : null;
  }
}

/** No media come as a ZIP file, so each of those is taken for a project with its files. */
export const isProjectFile = (file: File): boolean => /\.vidr\.json$/i.test(file.name) || isBundle(file);

/** Asks for a place the first time and writes to the same file after that. */
export const saveToFile = (): void => saveProject(store.getState().project);
export const saveToFileAs = (): void => saveProject(store.getState().project, true);

export function saveProject(project: Project, askAgain = false): void {
  const file = toFile(project);
  const picker = (window as PickerWindow).showSaveFilePicker;
  if (!picker) {
    download(file);
    remindOfRecordings(project);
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
    remindOfRecordings(project);
  });
}
