/** Keeps the browser's storage up to date with the open project. */
import type { EditorStore } from '../core/contracts';
import type { Id, Project } from '../core/types';
import { claimProject, releaseProject } from './locks';
import { rememberInTab, unstored, type Unstored, write } from './projects';

const SAVE_DELAY = 800;
const RETRY_DELAY = 10_000;

/** Edited projects that the browser has refused to store. They exist in this window only. */
let refused: readonly Project[] = [];
const listeners = new Set<() => void>();

export const unsavedProjects = {
  get: (): readonly Project[] => refused,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
};

let flushOpen: () => Promise<void> = () => Promise.resolve();

/** Stores what is waiting now, without the usual delay. False when the browser refuses to store the project. */
export async function saveNow(id: Id): Promise<boolean> {
  await flushOpen();
  return !unstored.get(id)?.failed;
}

/** The browser asks whether to leave the page. */
const holdPage = (e: BeforeUnloadEvent): void => e.preventDefault();

function report(): void {
  const next = [...unstored.values()].filter((u) => u.failed && u.edited).map((u) => u.project);
  if (next.length === refused.length && next.every((p, i) => p === refused[i])) return;
  refused = next;
  if (refused.length > 0) window.addEventListener('beforeunload', holdPage);
  else window.removeEventListener('beforeunload', holdPage);
  for (const fn of listeners) fn();
}

/**
 * Saves the open project shortly after every change, and at once when the page is hidden or another project is
 * opened. Returns a function that saves what is left and stops. What cannot be stored, such as with a full disk, is
 * kept and tried again, also after another project was opened. `onError` hears about the first failure.
 */
export function autosave(
  store: EditorStore,
  onError: (error: unknown) => void = (error) => console.error('The project could not be saved.', error),
): () => void {
  let seen = store.getState().project;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (delay: number): void => {
    clearTimeout(timer);
    timer = setTimeout(flush, delay);
  };

  const save = async (work: Unstored): Promise<void> => {
    const { id } = work.project;
    let failed = false;
    try {
      await write(work.project, work.edited);
    } catch (error) {
      failed = true;
      if (![...unstored.values()].some((u) => u.failed)) onError(error);
      if (timer === undefined) schedule(RETRY_DELAY);
    }
    // Something newer may be waiting by now.
    const now = unstored.get(id);
    if (now?.project === work.project && !failed) {
      unstored.delete(id);
      if (id !== store.getState().project.id) releaseProject(id);
    } else if (now && now.failed !== failed) {
      unstored.set(id, { ...now, failed });
    }
    report();
  };

  const flush = async (): Promise<void> => {
    clearTimeout(timer);
    timer = undefined;
    const saves = [...unstored.values()].map(save);
    report();
    await Promise.all(saves);
  };

  flushOpen = flush;

  const enter = (project: Project): void => {
    void claimProject(project.id);
    rememberInTab(project.id);
  };
  enter(seen);

  const unsubscribe = store.subscribe(() => {
    const { project } = store.getState();
    if (project === seen) return;
    const switched = project.id !== seen.id;
    if (switched) {
      flush();
      if (!unstored.has(seen.id)) releaseProject(seen.id);
      enter(project);
    }
    const before = unstored.get(project.id);
    unstored.set(project.id, { project, edited: !switched || (before?.edited ?? false), failed: before?.failed ?? false });
    seen = project;
    report();
    schedule(SAVE_DELAY);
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
