import { store } from '../../core/store';
import { ops } from '../../core/ops';
import { cuesOf, decodeText, formatSubtitles, fromCues, parseSubtitles, type SubtitleFormat } from '../../core/subtitle-files';
import { subtitleAt } from '../../core/subtitles';
import type { EditorState, ImportItem } from '../../core/contracts';
import type { Id, Subtitle } from '../../core/types';
import { attempt, toast, ui } from '../components/ui-state';
import { download } from '../components/download';
import { closeVoiceOver } from '../voice/recorder';

/** What menus, keys and the panes do with subtitles. */

const NONE: Subtitle[] = [];
const plural = (n: number) => `${n} subtitle${n === 1 ? '' : 's'}`;

export const subtitlesOf = (s: Pick<EditorState, 'project'>): Subtitle[] => s.project.subtitles?.items ?? NONE;

/** The one subtitle that is selected, or null. */
export function selectedSubtitle({ project, selection }: Pick<EditorState, 'project' | 'selection'>): Subtitle | null {
  return selection.length === 1 ? project.subtitles?.items.find((s) => s.id === selection[0]) ?? null : null;
}

/** Selects a subtitle and shows its first frame. */
export const goTo = ({ id, start }: Subtitle): void => store.set({ selection: [id], playhead: start, activeMonitor: 'project' });

/** Opens the text of a subtitle on the timeline. */
export function editSubtitle(id: Id): void {
  store.set({ selection: [id] });
  ui.set({ subtitleToEdit: id });
}

const lockedNote = () => toast('The subtitle track is locked. Unlock it first.', 'error');

/** Ready to type. Where there is one already, that one is opened. */
export function addSubtitle(start: number = store.getState().playhead): void {
  const { subtitles } = store.getState().project;
  if (subtitles?.locked) {
    lockedNote();
    return;
  }
  const there = subtitleAt(subtitles?.items ?? [], start);
  if (there) {
    editSubtitle(there.id);
    return;
  }
  let made: Id | null = null;
  store.edit('Add subtitle', (p) => {
    const { project, id } = ops.addSubtitle(p, { start });
    made = id;
    return project;
  });
  if (made) editSubtitle(made);
}

export const joinWithNext = (id: Id): void => store.edit('Join subtitles', (p) => ops.joinSubtitles(p, id));

export const deleteSubtitle = (id: Id): void => store.edit('Delete subtitle', (p) => ops.deleteClips(p, { ids: [id] }));

/** Nothing selected shows the look of all subtitles in the properties. */
export function editStyle(): void {
  store.edit('Subtitle track', (p) => (p.subtitles ? p : ops.setSubtitleTrack(p, { hidden: false })));
  store.set({ selection: [] });
  // The recorder has the place of the properties.
  closeVoiceOver();
  ui.set({ subtitleStyle: true });
}

/* ---------- files ---------- */

export const SUBTITLE_FILES = '.srt,.vtt';
const isSubtitleFile = (file: File): boolean => /\.(srt|vtt)$/i.test(file.name);

/** Hours of talking take a few hundred kilobytes. */
const LARGEST_FILE = 20e6;

export const importSubtitles = (file: File): void => attempt(`${file.name} could not be read.`, async () => {
  const { id } = store.getState().project;
  if (file.size > LARGEST_FILE) throw new Error('It is far too large for a file with subtitles.');
  const cues = parseSubtitles(decodeText(new Uint8Array(await file.arrayBuffer())));
  if (cues.length === 0) throw new Error('There are no subtitles in it, or it is not an .srt or .vtt file.');
  const { project } = store.getState();
  if (project.id !== id) throw new Error('Another project was opened in the meantime.');
  if (project.subtitles?.locked) {
    lockedNote();
    return;
  }
  const add = (replace: boolean) => {
    let placed = 0;
    store.edit('Import subtitles', (p) => {
      const result = ops.addSubtitles(p, { items: fromCues(cues, p.settings.fps), replace });
      placed = result.count;
      return result.project;
    });
    const missing = cues.length - placed;
    toast(`${plural(placed)} from ${file.name}.`, 'info',
      missing > 0 ? `${missing === 1 ? 'One' : missing} had no place of ${missing === 1 ? 'its' : 'their'} own on the track.` : undefined);
  };
  const old = subtitlesOf({ project }).length;
  if (old === 0) {
    add(true);
    return;
  }
  ui.set({
    question: {
      title: 'Import subtitles',
      text: `${file.name} has ${plural(cues.length)}, and the project has ${old} already.`,
      answers: [{ label: 'Add where there is room', run: () => add(false) }, { label: 'Replace all', run: () => add(true) }],
    },
  });
});

/**
 * Imports the subtitles among files of any kind, and returns the other files. They go to the times in the file, not to
 * where the file was dropped.
 */
export function takeSubtitles(items: ImportItem[]): ImportItem[] {
  const found = items.filter(({ file }) => isSubtitleFile(file));
  if (found[0]) importSubtitles(found[0].file);
  if (found.length > 1) toast(`Only ${found[0]!.file.name} is imported.`, 'info', 'Import files with subtitles one at a time.');
  return found.length > 0 ? items.filter((item) => !found.includes(item)) : items;
}

export function pickSubtitles(): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = SUBTITLE_FILES;
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) importSubtitles(file);
    input.remove();
  }, { once: true });
  input.addEventListener('cancel', () => input.remove(), { once: true });
  // Some browsers drop the event if the element is not in the document.
  input.hidden = true;
  document.body.append(input);
  input.click();
}

const TYPES: Record<SubtitleFormat, string> = { srt: 'application/x-subrip', vtt: 'text/vtt' };

export function subtitleFile(name: string, format: SubtitleFormat, range?: { from: number; to: number }): File {
  const { project } = store.getState();
  const text = formatSubtitles(cuesOf(subtitlesOf({ project }), project.settings.fps, range), format);
  return new File([text], `${name}.${format}`, { type: TYPES[format] });
}

export function saveSubtitles(format: SubtitleFormat): void {
  const name = store.getState().project.name.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').trim() || 'subtitles';
  download(subtitleFile(name, format));
}
