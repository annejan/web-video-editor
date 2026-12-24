import type { ExportJob, ExportOptions, ExportProgress, ExportResult, MixLoudness } from '../core/contracts';
import { measureMix } from '../audio';
import { claimPriority } from '../core/priority';
import type { Project } from '../core/types';
import { assetOfFile, media } from '../media';
import { createCompositor } from '../render';
import { abortError, ExportError, toExportError } from './errors';
import { exportName } from './names';
import { normaliseMix } from './normalise-mix';
import { checkMedia, planExport } from './preflight';
import { openOutputFile, removeOldExports, removeOwnExports } from './output-file';
import { type ExportDeps, renderTimeline } from './render-timeline';

export { exportCapabilities } from './formats';
export { afterNormalise } from './normalise-mix';
export { exportName } from './names';
export { removeOldExports } from './output-file';

/** Renders the project as it is now; later edits have no influence. */
export function startExport(
  project: Project, options: ExportOptions, sink: FileSystemFileHandle | null, onProgress: (p: ExportProgress) => void,
): ExportJob {
  const abort = new AbortController();
  const done = run(project, options, sink, onProgress, abort.signal, { media, createCompositor });
  return { done, cancel: () => abort.abort(abortError()) };
}

/** Loudness of the sound that this export would have, without `normalise`. */
export async function measureExport(
  project: Project, options: ExportOptions, onProgress: (share: number) => void, signal: AbortSignal,
): Promise<MixLoudness> {
  const plan = await planExport(project, options);
  checkMedia(project, plan.from, plan.to, { ...plan.options, video: null }, media);
  return measureMix(project, media, plan.from, plan.to, plan.sampleRate, { onProgress, signal });
}

/** Writing over a file that the project reads would destroy the original. */
async function checkTarget(project: Project, sink: FileSystemFileHandle): Promise<void> {
  const id = await assetOfFile(Object.keys(project.assets), sink);
  if (id === null) return;
  const name = project.assets[id]!.name;
  const emptied = await sink.getFile().then((file) => file.size === 0, () => false);
  throw new ExportError(`“${name}” is a file that this project uses, so the export cannot be written to it. Choose another name.`
    + (emptied ? ' The browser emptied the file when you agreed to replace it: put it back from another copy.' : ''));
}

async function run(
  project: Project, requested: ExportOptions, sink: FileSystemFileHandle | null,
  onProgress: (p: ExportProgress) => void, signal: AbortSignal, deps: ExportDeps,
): Promise<ExportResult> {
  let options = requested;
  const endPriority = claimPriority();
  try {
    if (sink) await checkTarget(project, sink);
    const plan = await planExport(project, requested);
    options = plan.options;
    onProgress({ phase: 'preparing', frame: 0, totalFrames: plan.to - plan.from, speed: 0 });
    checkMedia(project, plan.from, plan.to, options, deps.media);
    await removeOwnExports();
    await removeOldExports();
    signal.throwIfAborted();
    const normalised = await normaliseMix(project, plan, onProgress, signal, deps.media);
    const file = await openOutputFile(sink);
    try {
      const mimeType = await renderTimeline(project, plan, file, onProgress, signal, deps, normalised?.gain);
      const result = await file.finish(exportName(project, options.container), mimeType);
      return normalised ? { ...result, loudness: { before: normalised.before, after: normalised.after } } : result;
    } catch (error) {
      await file.discard();
      throw error;
    }
  } catch (error) {
    if (signal.aborted) throw abortError();
    throw toExportError(error, options, sink !== null);
  } finally {
    endPriority();
  }
}
