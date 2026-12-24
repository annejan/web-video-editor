import { store } from '../../core/store';
import type { Id, Project } from '../../core/types';

/** Runs an operation that makes clips as one undo step and selects them. */
export function place(label: string, fn: (p: Project) => { project: Project; clipIds: Id[] }): Id[] {
  let made: Id[] = [];
  store.edit(label, (p) => {
    const { project, clipIds } = fn(p);
    made = clipIds;
    return project;
  });
  if (made.length) store.set({ selection: made });
  return made;
}
