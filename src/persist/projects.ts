/** Projects in the browser's own storage. */
import type { Id, Project } from '../core/types';
import { idbDelete, idbGet, idbGetAll, idbTransaction } from './db';
import { projectFile } from './files';
import { claimProject, openElsewhere, releaseProject } from './locks';
import { validateProject } from './validate';

interface StoredProject {
  id: Id;
  name: string;
  /** Milliseconds since 1970 of the last edit, and of the last time it was the open project. */
  modified: number;
  opened: number;
  project: Project;
}

export interface Unstored {
  project: Project;
  /** False: only the fact that it is open is new. */
  edited: boolean;
  /** The browser has refused to store it. */
  failed: boolean;
}

/** What is newer than the storage, by project id. Kept by the autosave, which tries again until it is stored. */
export const unstored = new Map<Id, Unstored>();

/** A stored project that cannot be read. It stays in storage. */
export class DamagedProjectError extends Error {
  override name = 'DamagedProjectError';

  constructor(readonly project: { id: Id; name: string }, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

/** The project belongs to another tab. */
export class ProjectBusyError extends Error {
  override name = 'ProjectBusyError';

  constructor(readonly projectName = '') {
    super('It is open in another tab.');
  }
}

/** `edited` false only records that the project is open now; the time of its last edit stays. */
export async function write(project: Project, edited: boolean): Promise<void> {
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

function read({ id, name, project }: StoredProject): Project {
  try {
    return validateProject(project);
  } catch (error) {
    throw new DamagedProjectError({ id, name }, error);
  }
}

const TAB_KEY = 'vidr.project';
/** After a reload the page that went away may hold on to the project for a moment. */
const RELOAD_PATIENCE = 1000;

/** With several tabs, each comes back to its own project after a reload. */
export function rememberInTab(id: Id): void {
  try {
    sessionStorage.setItem(TAB_KEY, id);
  } catch {
    // Then the tab comes back to the project that was opened last.
  }
}

function rememberedInTab(): string | null {
  try {
    return sessionStorage.getItem(TAB_KEY);
  } catch {
    return null;
  }
}

/**
 * The project that this tab had open, else the one that was open last, claimed for this tab. Null if there is none.
 * Throws a `ProjectBusyError` or a `DamagedProjectError` if there is one but it cannot be used.
 */
export async function loadLast(): Promise<Project | null> {
  const records = await idbGetAll<StoredProject>('projects');
  const own = rememberedInTab();
  records.sort((a, b) => b.opened - a.opened);
  const last = records.find((r) => r.id === own) ?? records[0];
  if (!last) return null;
  if (!(await claimProject(last.id, RELOAD_PATIENCE))) throw new ProjectBusyError(last.name);
  try {
    // Read again: the other page may have stored its last change before it let go.
    return read((await idbGet<StoredProject>('projects', last.id)) ?? last);
  } catch (error) {
    releaseProject(last.id);
    throw error;
  }
}

export interface ListedProject {
  id: Id;
  name: string;
  modified: number;
  /** Open in another tab. */
  busy: boolean;
}

/** Most recently edited first. Also has the projects that could not be stored. */
export async function listProjects(): Promise<ListedProject[]> {
  const [records, elsewhere] = await Promise.all([idbGetAll<StoredProject>('projects'), openElsewhere()]);
  const known = new Map(records.map(({ id, name, modified }) => [id, { id, name, modified }]));
  for (const [id, { project, edited }] of unstored) if (edited) known.set(id, { id, name: project.name, modified: Date.now() });
  return [...known.values()].map((p) => ({ ...p, busy: elsewhere.has(p.id) })).sort((a, b) => b.modified - a.modified);
}

/** The newest version there is. Null if there is no such project; throws a `DamagedProjectError` if it cannot be read. */
export async function openProject(id: Id): Promise<Project | null> {
  const waiting = unstored.get(id);
  if (waiting) return waiting.project;
  const record = await idbGet<StoredProject>('projects', id);
  return record ? read(record) : null;
}

/** What is stored for a project, readable or not, as a file. */
export async function storedFile(id: Id): Promise<File | null> {
  const record = await idbGet<StoredProject>('projects', id);
  return record ? projectFile(record.name, record.project) : null;
}

export async function deleteProject(id: Id): Promise<void> {
  if (!(await claimProject(id))) throw new ProjectBusyError();
  try {
    await idbDelete('projects', id);
    unstored.delete(id);
  } finally {
    releaseProject(id);
  }
}
