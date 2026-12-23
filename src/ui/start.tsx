import type { Root } from 'react-dom/client';
import { ops } from '../core/ops';
import { store } from '../core/store';
import type { Project } from '../core/types';
import { removeOldExports } from '../export';
import { media } from '../media';
import { autosave, loadLast } from '../persist';
import { App } from './App';
import { pruneMedia } from './bin/forget';
import { toastError } from './components/ui-state';
import { installKeys } from './keys';
import { runShortcut } from './menu/actions';
import { load } from './menu/project-files';
import { player } from './services';

declare global {
  interface Window {
    /** For the end-to-end tests. */
    __vidr: { store: typeof store; media: typeof media; player: typeof player; ops: typeof ops };
  }
}

/** Opens the last project and shows the editor. */
export async function start(root: Root): Promise<void> {
  let last: Project | null = null;
  try {
    last = await loadLast();
  } catch (error) {
    // Private windows may refuse storage. Editing works all the same.
    toastError('Your projects could not be read. New work may not be kept when you close the page.', error);
  }
  load(last ?? ops.createProject());
  autosave(store, (error) => toastError('The project could not be saved in this browser. Save it to a file.', error));
  installKeys(runShortcut);
  window.__vidr = { store, media, player, ops };
  root.render(<App />);
  // Not while the page is starting: this reads all stored projects.
  setTimeout(() => {
    void pruneMedia();
    void removeOldExports();
  }, 10_000);
}
