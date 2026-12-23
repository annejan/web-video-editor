import { store } from '../../core/store';
import { pruneStoredMedia } from '../../media';
import { listProjects, openElsewhere, openProject } from '../../persist';

/**
 * Frees the storage of files that no project uses any more. Removing an asset can be undone, so its file is
 * not forgotten on the spot; this runs when the page starts and when a stored project is deleted.
 */
export async function pruneMedia(): Promise<void> {
  try {
    // Another tab may just have read files that are not in a stored project yet.
    if ((await openElsewhere()).size > 0) return;
    const keep = new Set<string>();
    for (const { id } of await listProjects()) {
      const project = await openProject(id);
      // Unreadable, so nobody knows what it uses: leave everything where it is.
      if (!project) return;
      for (const asset of Object.keys(project.assets)) keep.add(asset);
    }
    for (const asset of Object.keys(store.getState().project.assets)) keep.add(asset);
    await pruneStoredMedia(keep);
  } catch (error) {
    console.warn('Unused media could not be cleaned up', error);
  }
}
