import { store } from '../../core/store';
import type { Id } from '../../core/types';
import { pruneStoredMedia } from '../../media';
import { listProjects, openElsewhere, openProject } from '../../persist';

/**
 * Frees the storage of files that no project uses any more. Removing an asset can be undone, so its file is
 * not forgotten on the spot; this runs when the page starts and when a stored project is deleted, which had the assets in
 * `gone`.
 */
export async function pruneMedia(gone: Iterable<Id> = []): Promise<void> {
  try {
    // Another tab may just have read files that are not in a stored project yet.
    const isAlone = async (): Promise<boolean> => (await openElsewhere()).size === 0;
    if (!(await isAlone())) return;
    const keep = new Set<string>();
    for (const { id } of await listProjects()) {
      const project = await openProject(id);
      // Unreadable, so nobody knows what it uses: leave everything where it is.
      if (!project) return;
      for (const asset of Object.keys(project.assets)) keep.add(asset);
    }
    for (const asset of Object.keys(store.getState().project.assets)) keep.add(asset);
    await pruneStoredMedia(keep, gone, isAlone);
  } catch (error) {
    console.warn('Unused media could not be cleaned up', error);
  }
}
