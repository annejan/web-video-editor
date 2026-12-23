import type { ExportJob, ExportOptions, ExportProgress } from '../core/contracts';
import type { Project } from '../core/types';
import { media } from '../media';
import { createCompositor } from '../render';
import { abortError, toExportError } from './errors';
import { checkMedia, planExport } from './preflight';
import { openOutputFile, removeOldExports, removeOwnExports } from './output-file';
import { type ExportDeps, renderTimeline } from './render-timeline';

export { exportCapabilities } from './formats';
export { removeOldExports } from './output-file';

/** Renders the project as it is now; later edits have no influence. */
export function startExport(
  project: Project, options: ExportOptions, sink: FileSystemFileHandle | null, onProgress: (p: ExportProgress) => void,
): ExportJob {
  const abort = new AbortController();
  const done = run(project, options, sink, onProgress, abort.signal, { media, createCompositor });
  return { done, cancel: () => abort.abort(abortError()) };
}

const EXTENSION_UNSAFE = /[\\/:*?"<>|\p{Cc}]+/gu;

async function run(
  project: Project, requested: ExportOptions, sink: FileSystemFileHandle | null,
  onProgress: (p: ExportProgress) => void, signal: AbortSignal, deps: ExportDeps,
): Promise<{ file: File | null; bytes: number }> {
  let options = requested;
  try {
    const plan = await planExport(project, requested);
    options = plan.options;
    onProgress({ phase: 'preparing', frame: 0, totalFrames: plan.to - plan.from, speed: 0 });
    checkMedia(project, plan.from, plan.to, options, deps.media);
    await removeOwnExports();
    await removeOldExports();
    signal.throwIfAborted();
    const file = await openOutputFile(sink);
    try {
      const mimeType = await renderTimeline(project, plan, file, onProgress, signal, deps);
      const base = project.name.replace(EXTENSION_UNSAFE, ' ').trim() || 'video';
      return await file.finish(`${base}.${options.container}`, mimeType);
    } catch (error) {
      await file.discard();
      throw error;
    }
  } catch (error) {
    if (signal.aborted) throw abortError();
    throw toExportError(error, options, sink !== null);
  }
}
