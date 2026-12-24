import { useEffect, useSyncExternalStore } from 'react';
import { media } from '../../media';
import { attempt, toast } from '../components/ui-state';
import { isProjectFile, openProjectFile } from '../menu/project-files';
import { recorder } from '../voice/recorder';
import { importItems } from './import';

let dragging = false;
const listeners = new Set<() => void>();

function setDragging(on: boolean): void {
  if (dragging === on) return;
  dragging = on;
  for (const fn of listeners) fn();
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};

/** Files from outside the browser are being dragged over the window. */
export const useFileDrag = (): boolean => useSyncExternalStore(subscribe, () => dragging);

const hasFiles = (e: DragEvent): boolean => e.dataTransfer?.types.includes('Files') ?? false;

/** Takes files dropped anywhere. A pane that handles a drop itself calls preventDefault. */
export function useWindowDrop(): void {
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      // Over a pane that takes the files itself, such as the timeline, the bin does not light up.
      setDragging(!e.defaultPrevented);
      if (e.defaultPrevented) return;
      // Without this the browser would leave the page and show the file.
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDragging(false); };
    const drop = (e: DragEvent) => {
      setDragging(false);
      if (e.defaultPrevented || !e.dataTransfer || !hasFiles(e)) return;
      e.preventDefault();
      if (recorder.busy) {
        toast('Stop the recording first.', 'error');
        return;
      }
      const [first] = e.dataTransfer.files;
      if (first && e.dataTransfer.files.length === 1 && isProjectFile(first)) {
        openProjectFile(first);
        return;
      }
      // The browser empties the transfer when this handler returns, so it is read here.
      const items = media.itemsFromDrop(e.dataTransfer);
      attempt('The files could not be imported.', async () => importItems(await items));
    };
    // A drop that a pane handled may not reach `drop` above.
    const end = () => setDragging(false);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    window.addEventListener('drop', end, true);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      window.removeEventListener('drop', end, true);
    };
  }, []);
}
