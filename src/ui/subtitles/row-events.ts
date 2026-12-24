import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import { subtitleEnd, SUBTITLES } from '../../core/subtitles';
import { formatTimecode } from '../../core/time';
import type { Id, Subtitle } from '../../core/types';
import { withPartners } from '../components/clips';
import { ui } from '../components/ui-state';
import { keyLabel } from '../keys';
import { hasClipboard, runShortcut } from '../menu/actions';
import { spacerGesture } from '../timeline/clip-gestures';
import { type MenuEntry, openMenu } from '../timeline/ContextMenu';
import { clipAtPixel } from '../timeline/lane-geometry';
import { setLive } from '../timeline/live';
import { beginDrag, commit, isDragging } from '../timeline/pointer';
import { scrubTo } from '../timeline/Ruler';
import { bandGesture, pressClip, select } from '../timeline/selection';
import { createSnapper, signedTimecode } from '../timeline/snapping';
import { view } from '../timeline/view';
import { addSubtitle, deleteSubtitle, editStyle, editSubtitle, goTo, joinWithNext, pickSubtitles, subtitlesOf } from './actions';

/** What the user does on the subtitle track, by tool and by what is under the pointer. */

const isLocked = (): boolean => store.getState().project.subtitles?.locked ?? false;

function subtitleUnder({ target, clientX }: { target: EventTarget; clientX: number }): Subtitle | null {
  const items = subtitlesOf(store.getState());
  const id = target instanceof Element ? target.closest<HTMLElement>('[data-subtitle-id]')?.dataset['subtitleId'] : undefined;
  return id ? items.find((s) => s.id === id) ?? null : clipAtPixel(items, view.pixelAt(clientX), view.zoom);
}

/** Moves the selection, or the one subtitle that is not in it. Clips that are selected too come along. */
function moveGesture(ev: globalThis.PointerEvent, anchor: Subtitle, wanted: Id[], onClick: () => void): void {
  const { project } = store.getState();
  const { fps } = project.settings;
  const clips = withPartners(project, wanted).map((m) => m.clip);
  const moving = [...clips, ...subtitlesOf({ project }).filter((s) => wanted.includes(s.id))];
  const ids = moving.map((m) => m.id);
  const snap = createSnapper(project, ids);
  const edges = moving.flatMap((m) => [m.start, m.start + m.duration]);
  const earliest = Math.min(...moving.map((m) => m.start));
  let result = project;
  beginDrag(ev, {
    autoScroll: 'x',
    click: onClick,
    move(p) {
      const snapped = snap(edges, Math.max(p.delta, -earliest));
      const delta = Math.round(snapped.delta);
      result = ops.moveClips(project, { ids, anchorId: anchor.id, deltaFrames: delta, trackDelta: 0 });
      const start = subtitlesOf({ project: result }).find((s) => s.id === anchor.id)?.start ?? anchor.start;
      setLive({
        gesture: 'move', preview: result, ghosts: new Set(ids),
        // It may have ended up elsewhere, where there was room.
        snap: start - anchor.start === delta ? snapped.snappedTo : null,
        hint: { x: p.clientX, y: p.clientY, text: `${formatTimecode(start, fps)}  ${signedTimecode(start - anchor.start, fps)}` },
      });
    },
    end: () => commit(ids.length > 1 ? 'Move subtitles' : 'Move subtitle', project, result),
  });
}

function trimGesture(ev: globalThis.PointerEvent, subtitle: Subtitle, edge: 'start' | 'end'): void {
  const { project } = store.getState();
  const { fps } = project.settings;
  const at = edge === 'start' ? subtitle.start : subtitleEnd(subtitle);
  const snap = createSnapper(project, [subtitle.id]);
  let result = project;
  beginDrag(ev, {
    autoScroll: 'x',
    threshold: 2,
    move(p) {
      const snapped = snap([at], p.delta);
      result = ops.trimSubtitle(project, { id: subtitle.id, edge, delta: Math.round(snapped.delta) });
      const now = subtitlesOf({ project: result }).find((s) => s.id === subtitle.id) ?? subtitle;
      const edgeNow = edge === 'start' ? now.start : subtitleEnd(now);
      setLive({
        gesture: 'trim', preview: result, ghosts: new Set([subtitle.id]), snap: edgeNow === snapped.snappedTo ? edgeNow : null,
        hint: { x: p.clientX, y: p.clientY, text: `${formatTimecode(now.duration, fps)}  ${signedTimecode(now.duration - subtitle.duration, fps)}` },
      });
    },
    end: () => commit('Trim subtitle', project, result),
  });
}

function cutAt(clientX: number, subtitle: Subtitle): void {
  const inside = (frame: number) => frame > subtitle.start && frame < subtitleEnd(subtitle);
  const at = Math.min(subtitleEnd(subtitle) - 1, Math.max(subtitle.start + 1, Math.round(view.frameAt(clientX))));
  const snap = createSnapper(store.getState().project, [], { useful: inside });
  const frame = Math.round(at + snap([at], 0).delta);
  store.edit('Split subtitle', (p) => ops.splitAt(p, { frame, ids: [subtitle.id] }));
}

export function onRowPointerDown(e: PointerEvent): void {
  if (e.button !== 0 || isDragging()) return;
  view.body?.focus({ preventScroll: true });
  const { tool, selection } = store.getState();
  const ev = e.nativeEvent;
  store.set({ activeMonitor: 'project' });
  const subtitle = subtitleUnder(e);
  if (tool === 'spacer') {
    spacerGesture(ev, SUBTITLES);
    return;
  }
  if (tool === 'razor') {
    if (subtitle && !isLocked()) cutAt(e.clientX, subtitle);
    return;
  }
  if (!subtitle) {
    const frame = view.frameAt(e.clientX);
    bandGesture(ev, () => {
      if (!e.shiftKey && !e.ctrlKey && !e.metaKey) select([]);
      scrubTo(frame);
    });
    return;
  }
  const { id } = subtitle;
  const part = (e.target as Element).closest<HTMLElement>('[data-part]')?.dataset['part'];
  if (isLocked()) {
    bandGesture(ev, pressClip(id, e));
  } else if (part === 'trim-start' || part === 'trim-end') {
    if (!selection.includes(id)) select([id]);
    trimGesture(ev, subtitle, part === 'trim-start' ? 'start' : 'end');
  } else {
    const onClick = pressClip(id, e);
    const chosen = store.getState().selection;
    moveGesture(ev, subtitle, chosen.includes(id) ? chosen : [id], onClick);
  }
}

/** On a subtitle opens its text; beside it adds one there. */
export function onRowDoubleClick(e: MouseEvent): void {
  if (store.getState().tool !== 'select' || isLocked()) return;
  const subtitle = subtitleUnder(e);
  if (subtitle) editSubtitle(subtitle.id);
  else addSubtitle(Math.max(0, Math.floor(view.frameAt(e.clientX))));
}

export function onRowContextMenu(e: MouseEvent): void {
  e.preventDefault();
  if (isDragging()) return;
  const box = (e.target as Element).getBoundingClientRect();
  // The menu key gives the element's corner or nothing as position.
  const x = e.clientX || Math.max(box.left + 8, view.lanes?.getBoundingClientRect().left ?? 0);
  const y = e.clientY || box.top + 8;
  const frame = Math.max(0, Math.round(view.frameAt(x)));
  const subtitle = subtitleUnder({ target: e.target, clientX: x });
  if (subtitle && !store.getState().selection.includes(subtitle.id)) select([subtitle.id]);
  openMenu(x, y, subtitle ? subtitleMenu(subtitle, frame) : rowMenu(frame));
}

function subtitleMenu(subtitle: Subtitle, frame: number): MenuEntry[] {
  const locked = isLocked();
  const { id } = subtitle;
  const isLast = subtitlesOf(store.getState()).at(-1)?.id === id;
  return [
    { label: 'Edit text', keys: 'F2', disabled: locked, run: () => editSubtitle(id) },
    { label: 'Go to its start', run: () => goTo(subtitle) },
    'separator',
    {
      label: 'Split here', disabled: locked || frame <= subtitle.start || frame >= subtitleEnd(subtitle),
      run: () => store.edit('Split subtitle', (p) => ops.splitAt(p, { frame, ids: [id] })),
    },
    { label: 'Join with the next', disabled: locked || isLast, run: () => joinWithNext(id) },
    'separator',
    { label: 'Cut', keys: keyLabel('cut'), disabled: locked, run: () => runShortcut('cut') },
    { label: 'Copy', keys: keyLabel('copy'), run: () => runShortcut('copy') },
    { label: 'Delete', keys: keyLabel('delete'), disabled: locked, run: () => runShortcut('delete') },
  ];
}

export function rowMenu(frame: number | null): MenuEntry[] {
  const { project, playhead } = store.getState();
  const locked = isLocked();
  const items = subtitlesOf({ project });
  return [
    { label: frame === null ? 'Add subtitle at the playhead' : 'Add subtitle here', disabled: locked, run: () => addSubtitle(frame ?? playhead) },
    {
      label: 'Paste here', disabled: locked || !hasClipboard(),
      run: () => { if (frame !== null) store.set({ playhead: frame }); runShortcut('paste'); },
    },
    { label: 'Select all subtitles', disabled: locked || items.length === 0, run: () => select(items.map((s) => s.id)) },
    'separator',
    { label: 'Import subtitles…', disabled: locked, run: pickSubtitles },
    { label: 'Look of the subtitles', run: editStyle },
    { label: 'List of subtitles', checked: ui.getState().subtitleList, run: () => ui.set({ subtitleList: !ui.getState().subtitleList }) },
  ];
}

/** Keys for a subtitle that was reached with Tab, the same as for clips. */
export function onRowKeyDown(e: KeyboardEvent, setFocus: (subtitle: Subtitle) => void): void {
  const items = subtitlesOf(store.getState());
  const at = items.findIndex((s) => s.id === (e.target as HTMLElement).dataset['subtitleId']);
  const subtitle = items[at];
  if (!subtitle || e.altKey) return;
  if (e.key === 'Enter') {
    pressClip(subtitle.id, e)();
  } else if (e.ctrlKey || e.metaKey || e.shiftKey) {
    return;
  } else if (e.key === 'F2') {
    if (!isLocked()) editSubtitle(subtitle.id);
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const next = items[at + (e.key === 'ArrowLeft' ? -1 : 1)];
    if (next) setFocus(next);
  } else if (e.key === 'Delete' && !store.getState().selection.includes(subtitle.id)) {
    if (!isLocked()) deleteSubtitle(subtitle.id);
  } else {
    return;
  }
  e.preventDefault();
  e.stopPropagation();
}
