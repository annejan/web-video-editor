import type { Id, Project } from '../core/types';
import { RELEASE } from '../version';
import { type BundledFile, ProjectFormatError, validateProject } from './validate';

/** A project of this size would hold hundreds of thousands of clips; anything larger is some other file. */
export const MAX_PROJECT_BYTES = 256 * 1024 * 1024;

/** A name that every file system takes. */
function fileName(name: string): string {
  const safe = name
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 100)
    .trim();
  return `${safe || 'project'}.vidr.json`;
}

export const projectFile = (name: string, content: unknown): File =>
  new File([JSON.stringify(content, null, 1)], fileName(name), { type: 'application/json' });

/**
 * `savedWith` is only there to tell where a file came from, and `files` where its media are when they are saved with it.
 * They are not part of the project and are dropped on opening.
 */
export const toFile = (project: Project, files?: Record<Id, BundledFile>): File =>
  projectFile(project.name, { savedWith: `vidr editor ${RELEASE.version}`, ...(files && { files }), ...project });

/** Whether two versions of a project have the same content. */
export function sameProject(a: Project, b: Project): boolean {
  if (a === b) return true;
  // Checking a project also puts its fields in a fixed order.
  const plain = (p: Project): string => JSON.stringify(validateProject(p));
  try {
    return plain(a) === plain(b);
  } catch {
    return false;
  }
}

/** Checks everything; throws an error that can be shown to the user. */
export const fromFile = async (file: Blob): Promise<Project> => validateProject(await readJson(file));

/** What is in a project file, before it is checked. */
export async function readJson(file: Blob): Promise<unknown> {
  if (file.size > MAX_PROJECT_BYTES) throw new ProjectFormatError('This file is too large to be a project.');
  const content = await file.text();
  try {
    return JSON.parse(content);
  } catch {
    throw new ProjectFormatError('This is not a valid project file: it does not contain readable JSON.');
  }
}
