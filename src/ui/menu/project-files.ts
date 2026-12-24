import { newId } from '../../core/factory';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import type { Id, Project } from '../../core/types';
import { media } from '../../media';
import {
  claimProject, DamagedProjectError, fromFile, openProject, ProjectBusyError, releaseProject, sameProject, storedFile, toFile, unsavedProjects,
} from '../../persist';
import { download } from '../components/download';
import { attempt, isAbort, toast, toastError, ui } from '../components/ui-state';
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
function leaving(go: () => void): void {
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
  input.accept = '.json,application/json';
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) openProjectFile(file);
  });
  input.click();
}

export const openProjectFile = (file: File): void => attempt(`${file.name} could not be opened.`, async () => {
  const project = await fromFile(file);
  leaving(() => attempt(`${file.name} could not be opened.`, async () => {
    const known = await knownVersion(project.id);
    if (known && known === store.getState().project && sameProject(known, project)) {
      toast(`${project.name} is open already.`);
      return;
    }
    // The browser may have a newer version, or another tab may have it open. Saving must not replace that one.
    if ((known === null || (known && sameProject(known, project))) && await claimProject(project.id)) {
      load(project);
      toast(`Opened ${project.name}.`);
      return;
    }
    load({ ...project, id: newId(), name: `${project.name.replace(COPY, '')}${COPY}` });
    toast(`Opened ${project.name} as a copy, because this browser has another version of it. Both are under Open project.`);
  }));
});

const COPY = ' (from file)';

/** This browser's version of a project; null if there is none, undefined if it cannot be read. */
async function knownVersion(id: Id): Promise<Project | null | undefined> {
  const { project } = store.getState();
  if (project.id === id) return project;
  try {
    return await openProject(id);
  } catch (error) {
    // Without storage there is nothing to replace.
    return error instanceof DamagedProjectError ? undefined : null;
  }
}

export const isProjectFile = (file: File): boolean => /\.vidr\.json$/i.test(file.name);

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
