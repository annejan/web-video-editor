import { readBundle, unpackBundle } from '../../bundle';
import { sameProject } from '../../persist';
import { attempt, type Opening, toast, ui } from '../components/ui-state';
import { enter, isOpen, knownVersion, leaving } from '../menu/project-files';
import { media } from '../../media';

/** Opening a project that was saved with all its files. */

/** Milliseconds between two steps of the progress bar. */
const STEP = 100;

export function openBundle(file: File): void {
  const failed = `${file.name} could not be opened.`;
  if (ui.getState().opening) {
    toast('Another project is being opened. Wait until that is done, or cancel it.', 'error');
    return;
  }
  attempt(failed, async () => {
    const bundle = await readBundle(file);
    leaving(() => attempt(failed, async () => {
      const { project } = bundle;
      const known = await knownVersion(project.id);
      const work = new AbortController();
      const opening: Opening = { name: file.name, progress: null, cancel: () => work.abort() };
      ui.set({ opening });
      let shown = 0;
      try {
        const { project: ready, copied, release } = await unpackBundle(bundle, {
          isHere: Boolean(known && sameProject(known, project)),
          signal: work.signal,
          onProgress(progress) {
            const now = performance.now();
            if (now - shown < STEP) return;
            shown = now;
            ui.set({ opening: { ...opening, progress } });
          },
        });
        try {
          if (isOpen(ready)) {
            await media.restore(Object.values(ready.assets));
            toast(copied === 0 ? `${ready.name} is open already.`
              : `${ready.name} is open already. ${copied === 1 ? 'A file that was missing was' : `${copied} files that were missing were`} taken from ${file.name}.`);
          } else {
            await enter(ready);
          }
        } finally {
          release();
        }
      } finally {
        ui.set({ opening: null });
      }
    }));
  });
}
