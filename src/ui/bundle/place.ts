import { ZipError } from '../../bundle';
import { isAbort } from '../components/ui-state';

/** Where the user wants the file, and what to say when it cannot be written there. */

interface PickerWindow {
  showSaveFilePicker?: (o: { suggestedName: string; id: string; types: { description: string; accept: Record<string, `.${string}`[]> }[] }) => Promise<FileSystemFileHandle>;
}

/** Null when this browser has no such window, or not here: the file is then offered as a download. Call from a click. */
export async function pickPlace(suggestedName: string): Promise<FileSystemFileHandle | null | 'cancelled'> {
  const picker = (window as PickerWindow).showSaveFilePicker;
  if (!picker) return null;
  try {
    return await picker.call(window, {
      suggestedName, id: 'bundle', types: [{ description: 'Project with all files', accept: { 'application/zip': ['.zip'] } }],
    });
  } catch (error) {
    if (isAbort(error)) return 'cancelled';
    console.warn('No save window, the file is offered as a download', error);
    return null;
  }
}

/** A sentence that the user can do something with. */
export function reasonOf(error: unknown, toChosenFile: boolean): string {
  if (error instanceof ZipError) return error.message;
  const [name, detail] = error instanceof Error ? [error.name, error.message] : ['', String(error)];
  if (name === 'QuotaExceededError') {
    return toChosenFile ? 'The disk is full. Free some space or save the file on another disk.'
      : 'The browser has no storage space left for the file. Free some disk space, or use Chrome or Edge, which write it straight to a file.';
  }
  if (name === 'NotAllowedError' || name === 'NoModificationAllowedError' || name === 'NotFoundError') {
    return `The file could not be written. It may be open in another program, or the folder is read-only. (${detail})`;
  }
  return `The browser reported: ${detail}`;
}
