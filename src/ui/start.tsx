import type { Root } from 'react-dom/client';
import { ops } from '../core/ops';
import { store } from '../core/store';
import type { Project } from '../core/types';
import { removeOldExports } from '../export';
import { media } from '../media';
import { autosave, DamagedProjectError, loadLast, ProjectBusyError } from '../persist';
import { proxies } from '../proxy';
import { RELEASE } from '../version';
import { App } from './App';
import { pruneMedia } from './bin/forget';
import { setUpProxies } from './bin/proxies';
import { openDialog, toast, toastError } from './components/ui-state';
import { installKeys } from './keys';
import { runShortcut } from './menu/actions';
import { load, reportDamaged } from './menu/project-files';
import { player } from './services';
import { installRecordingKeys } from './voice/actions';
import { guardRecording, offerInterrupted } from './voice/recorder';

declare global {
  interface Window {
    /** For the end-to-end tests. */
    __vidr: { store: typeof store; media: typeof media; player: typeof player; ops: typeof ops; proxies: typeof proxies; version: string };
  }
}

/** Opens the last project and shows the editor. */
export async function start(root: Root): Promise<void> {
  let last: Project | null = null;
  try {
    last = await loadLast();
  } catch (error) {
    if (error instanceof ProjectBusyError) {
      toast(`${error.projectName} is open in another tab, so this tab starts with a new project.`, 'info', undefined,
        { label: 'Open project…', run: () => openDialog('projects') });
    } else if (error instanceof DamagedProjectError) {
      reportDamaged(error);
    } else {
      // Private windows may refuse storage. Editing works all the same.
      toastError('Your projects could not be read. New work may not be kept when you close the page.', error);
    }
  }
  setUpProxies();
  load(last ?? ops.createProject());
  autosave(store, (error) => toastError('The project could not be saved in this browser. Save it to a file.', error));
  installKeys(runShortcut);
  installRecordingKeys();
  guardRecording();
  window.__vidr = { store, media, player, ops, proxies, version: RELEASE.version };
  root.render(<App />);
  void offerInterrupted();
  // Not while the page is starting: this reads all stored projects.
  setTimeout(() => {
    void pruneMedia();
    void removeOldExports();
  }, 10_000);
}
