import type { Project } from '../core/types';
import { ProjectFormatError, validateProject } from './validate';

/** A project of this size would hold hundreds of thousands of clips; anything larger is some other file. */
const MAX_BYTES = 256 * 1024 * 1024;

/** A name that every file system takes. */
function fileName(name: string): string {
  const safe = name
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 100)
    .trim();
  return `${safe || 'project'}.vidr.json`;
}

export const toFile = (project: Project): File =>
  new File([JSON.stringify(project, null, 1)], fileName(project.name), { type: 'application/json' });

/** Checks everything; throws an error that can be shown to the user. */
export async function fromFile(file: File): Promise<Project> {
  if (file.size > MAX_BYTES) throw new ProjectFormatError('This file is too large to be a project.');
  const content = await file.text();
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    throw new ProjectFormatError('This is not a valid project file: it does not contain readable JSON.');
  }
  return validateProject(value);
}
