import type { ClipboardData } from '../../core/contracts';
import { projectDuration } from '../../core/evaluate';
import { adoptClipLuts } from '../../core/lut';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import type { Id, Project, TrackKind } from '../../core/types';
import { usableStreams } from '../bin/drag';
import { findClip } from '../components/clips';
import { openDialog, toast, ui } from '../components/ui-state';
import type { ShortcutId } from '../keys';
import { activeTransport, monitorAsset, seekFrame, shuttle } from '../monitor/transport';
import { clampZoom } from '../timeline/view';
import { addSubtitle } from '../subtitles/actions';
import { recordingTakesKey, voiceOverKey } from '../voice/actions';
import { closeVoiceOver } from '../voice/recorder';
import { place } from './place';
import { saveToFile } from './project-files';
import { freezeAtPlayhead, reverseSelection } from './time-actions';

/** Everything the menus, keys and buttons can do. Decides nothing about editing itself: that is in `ops`. */

let clipboard: ClipboardData | null = null;
export const hasClipboard = (): boolean => clipboard !== null;

function endOf(ids: Id[]): number | null {
  const wanted = new Set(ids);
  const { tracks, subtitles } = store.getState().project;
  const ends = [...tracks.flatMap((t) => t.clips), ...(subtitles?.items ?? [])].filter((c) => wanted.has(c.id)).map((c) => c.start + c.duration);
  return ends.length ? Math.max(...ends) : null;
}

/** Puts an asset at the playhead and moves the playhead behind it, ready for the next one. */
export function placeAssetAtPlayhead(assetId: Id, mode: 'insert' | 'overwrite', marks?: { in: number | null; out: number | null }): void {
  const { project, playhead } = store.getState();
  const asset = project.assets[assetId];
  if (!asset) return;
  const streams = usableStreams(asset);
  if (!streams) {
    toast(`${asset.name} cannot be used: this browser cannot decode it.`, 'error');
    return;
  }
  const ids = place(mode === 'insert' ? 'Insert clip' : 'Overwrite with clip', (p) => ops.placeAsset(p, {
    assetId, trackId: null, start: playhead, mode, streams,
    ...(marks && marks.in !== null ? { sourceIn: marks.in } : {}),
    ...(marks && marks.out !== null ? { sourceOut: marks.out } : {}),
  }));
  const end = endOf(ids);
  if (end !== null) seekFrame(end);
}

function placeFromMonitor(mode: 'insert' | 'overwrite'): void {
  const asset = monitorAsset();
  if (!asset) {
    toast('Open a clip in the clip monitor first: double-click it in the bin.');
    return;
  }
  const { in: from, out: to } = store.getState().clipMonitor;
  placeAssetAtPlayhead(asset.id, mode, { in: from, out: to });
}

function removeSelection(ripple: boolean): void {
  const { selection } = store.getState();
  if (!selection.length) return;
  store.edit(ripple ? 'Delete and close gap' : 'Delete', (p) => ops.deleteClips(p, { ids: selection, ripple }));
  store.set({ selection: [] });
}

function copy(): boolean {
  const { project, selection } = store.getState();
  if (!selection.length) return false;
  clipboard = ops.copyClips(project, selection);
  return true;
}

const setTool = (tool: 'select' | 'razor' | 'spacer' | 'slip') => () => store.set({ tool });
const zoomBy = (factor: number) => () =>
  store.set({ zoom: clampZoom(store.getState().zoom * factor) });

export const SHORTCUT_ACTIONS: Record<ShortcutId, () => void> = {
  play: () => activeTransport().toggle(),
  reverse: () => shuttle(activeTransport(), -1),
  stop: () => activeTransport().pause(),
  forward: () => shuttle(activeTransport(), 1),
  'frame-back': () => activeTransport().frames(-1),
  'frame-forward': () => activeTransport().frames(1),
  'second-back': () => activeTransport().seconds(-1),
  'second-forward': () => activeTransport().seconds(1),
  'previous-cut': () => activeTransport().cut(-1),
  'next-cut': () => activeTransport().cut(1),
  'go-start': () => activeTransport().start(),
  'go-end': () => activeTransport().end(),

  'mark-in': () => activeTransport().markIn(),
  'mark-out': () => activeTransport().markOut(),
  insert: () => placeFromMonitor('insert'),
  overwrite: () => placeFromMonitor('overwrite'),
  'voice-over': voiceOverKey,
  marker: () => store.edit('Add marker', (p) => ops.addMarker(p, store.getState().playhead)),

  'tool-select': setTool('select'),
  'tool-razor': setTool('razor'),
  'tool-spacer': setTool('spacer'),
  'tool-slip': setTool('slip'),
  snapping: () => store.set({ snapping: !store.getState().snapping }),

  undo: () => store.undo(),
  redo: () => store.redo(),
  cut: () => { if (copy()) removeSelection(false); },
  copy: () => { copy(); },
  paste() {
    const data = clipboard;
    if (!data) return;
    const { playhead, project } = store.getState();
    if (!adoptClipLuts(project, [], data.luts)) {
      toast('There is no room for the look-up tables of these clips.', 'error', 'The tables of a project take too much room together. Use fewer of them, or smaller ones.');
      return;
    }
    const end = endOf(place('Paste', (p) => ops.pasteClips(p, { data, frame: playhead })));
    if (end !== null) seekFrame(end);
  },
  delete: () => removeSelection(false),
  'ripple-delete': () => removeSelection(true),
  'select-all'() {
    const { tracks, subtitles } = store.getState().project;
    const free = [...tracks.filter((t) => !t.locked).flatMap((t) => t.clips), ...(subtitles && !subtitles.locked ? subtitles.items : [])];
    store.set({ selection: free.map((c) => c.id) });
  },
  subtitle: () => addSubtitle(),
  split() {
    const { selection, playhead } = store.getState();
    store.edit('Split', (p) => {
      // Selected clips under the playhead, else everything under it.
      const split = selection.length ? ops.splitAt(p, { frame: playhead, ids: selection }) : p;
      return split === p ? ops.splitAt(p, { frame: playhead }) : split;
    });
  },
  'reverse-clip': reverseSelection,
  'freeze-frame': freezeAtPlayhead,

  'zoom-in': zoomBy(1.25),
  'zoom-out': zoomBy(1 / 1.25),
  'zoom-fit': () => window.dispatchEvent(new CustomEvent('vidr:zoom-fit')),

  save: saveToFile,
  shortcuts: () => openDialog('shortcuts'),
};

export function runShortcut(id: ShortcutId): void {
  if (!recordingTakesKey(id)) SHORTCUT_ACTIONS[id]();
}

/* ---------- not on a key ---------- */

/** Selects a title and puts the keyboard in its text, in the properties. */
export function editTitle(id: Id): void {
  if (findClip(store.getState().project, id)?.clip.kind !== 'title') return;
  if (!store.getState().selection.includes(id)) store.set({ selection: [id] });
  // The recorder has the place of the properties.
  closeVoiceOver();
  ui.set({ titleToEdit: id });
}

/** Ready to type. By default at the playhead, where nothing is in its way. */
export const addTitle = (trackId: Id | null = null, start: number = store.getState().playhead): void => {
  const [id] = place('Add title', (p) => ops.placeTitle(p, { trackId, start }));
  if (id) editTitle(id);
};

/** Keeps the pitch, unless that was switched off for this clip. Says why when the speed is not possible. */
export function changeSpeed(id: Id, speed: number): void {
  const old = findClip(store.getState().project, id)?.clip;
  const keepPitch = old?.kind === 'media' ? old.keepPitch ?? true : undefined;
  store.edit('Change speed', (p) => ops.setSpeed(p, { id, speed, keepPitch }));
  const now = findClip(store.getState().project, id)?.clip;
  if (now !== old || (old?.kind === 'media' && old.speed === speed)) return;
  toast('There is no room for this speed: the clip or its partner would run into the next one, or is on a locked track. Make room behind it first.', 'error');
}

export const addColour = (): void => {
  place('Add colour', (p) => ops.placeColor(p, { trackId: null, start: store.getState().playhead }));
};

export const addTrack = (kind: TrackKind): void =>
  store.edit(kind === 'video' ? 'Add video track' : 'Add audio track', (p) => ops.addTrack(p, kind));

export const linkSelection = (): void => {
  const { selection } = store.getState();
  store.edit('Link clips', (p) => ops.linkClips(p, selection));
};

export const unlinkSelection = (): void => {
  const { selection } = store.getState();
  store.edit('Unlink clips', (p) => ops.unlinkClips(p, selection));
};

export const isEmptyTimeline = (p: Project): boolean => projectDuration(p) === 0;
