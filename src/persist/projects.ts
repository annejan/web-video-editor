/** Projects in the browser's own storage. */
import type { EditorStore } from '../core/contracts';
import type { Id, Project } from '../core/types';
import { idbDelete, idbGet, idbGetAll, idbTransaction } from './db';
import { validateProject } from './validate';

const SAVE_DELAY = 800;

interface StoredProject {
  id: Id;
  name: string;
  /** Milliseconds since 1970 of the last edit, and of the last time it was the open project. */
  modified: number;
  opened: number;
  project: Project;
}

/** `edited` false only records that the project is open now; the time of its last edit stays. */
async function write(project: Project, edited: boolean): Promise<void> {
  const now = Date.now();
  await idbTransaction('projects', 'readwrite', (objects) => {
    const save = (modified: number) => {
      const record: StoredProject = { id: project.id, name: project.name, modified, opened: now, project };
      objects.put(record, project.id);
      // Without waiting for the answer: the page may be closing, and an uncommitted transaction would be lost.
      objects.transaction.commit();
    };
    if (edited) {
      save(now);
      return;
    }
    const request: IDBRequest<StoredProject | undefined> = objects.get(project.id);
    request.onsuccess = () => save(request.result?.modified ?? now);
  });
}

/**
 * Saves the open project shortly after every change, and at once when the page is hidden or another project is
 * opened. Returns a function that saves what is left and stops. `onError` hears about failures, such as a full disk;
 * the project is then tried again with the next change.
 */
export function autosave(
  store: EditorStore,
  onError: (error: unknown) => void = (error) => console.error('The project could not be saved.', error),
): () => void {
  let seen = store.getState().project;
  let pending: { project: Project; edited: boolean } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = (): void => {
    clearTimeout(timer);
    timer = undefined;
    if (!pending) return;
    const { project, edited } = pending;
    pending = null;
    write(project, edited).catch((error: unknown) => {
      // Keep it for the next flush, unless something newer is waiting already.
      if (!pending && seen === project) pending = { project, edited };
      onError(error);
    });
  };

  const unsubscribe = store.subscribe(() => {
    const { project } = store.getState();
    if (project === seen) return;
    const switched = project.id !== seen.id;
    if (switched) flush();
    pending = { project, edited: !switched };
    seen = project;
    clearTimeout(timer);
    timer = setTimeout(flush, SAVE_DELAY);
  });

  const onHide = (): void => {
    if (document.visibilityState === 'hidden') flush();
  };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', onHide);

  return () => {
    unsubscribe();
    window.removeEventListener('pagehide', flush);
    document.removeEventListener('visibilitychange', onHide);
    flush();
  };
}

/** The project that was open last. Null if there is none, or if it cannot be read; it then stays in storage. */
export async function loadLast(): Promise<Project | null> {
  const records = await idbGetAll<StoredProject>('projects');
  records.sort((a, b) => b.opened - a.opened);
  const last = records[0];
  if (!last) return null;
  try {
    return validateProject(last.project);
  } catch (error) {
    console.error(`The last project, ${last.name}, could not be read.`, error);
    return null;
  }
}

/** Most recently edited first. */
export async function listProjects(): Promise<{ id: Id; name: string; modified: number }[]> {
  const records = await idbGetAll<StoredProject>('projects');
  return records
    .map(({ id, name, modified }) => ({ id, name, modified }))
    .sort((a, b) => b.modified - a.modified);
}

/** Null if there is no such project; throws a readable error if it is damaged. */
export async function openProject(id: Id): Promise<Project | null> {
  const record = await idbGet<StoredProject>('projects', id);
  return record ? validateProject(record.project) : null;
}

export const deleteProject = (id: Id): Promise<void> => idbDelete('projects', id);
