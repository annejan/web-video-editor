import { isStill, ops, sourceRange } from '../../core/ops';
import { store } from '../../core/store';
import { fpsValue } from '../../core/time';
import type { Clip, Id, Project, Track, TrackKind } from '../../core/types';
import { findClip } from '../components/clips';
import { openDialog, ui } from '../components/ui-state';
import { keyLabel } from '../keys';
import { addTitle, changeSpeed, editTitle, hasClipboard, linkSelection, runShortcut, unlinkSelection } from '../menu/actions';
import { place } from '../menu/place';
import { holdPicture, setReversed } from '../menu/time-actions';
import { normaliseClips, soundsOf, TARGETS } from '../normalise';
import { addSubtitle } from '../subtitles/actions';
import type { MenuEntry } from './ContextMenu';
import { setTrackHeights, saveTrackHeights } from './layout';
import { withLinks } from './selection';


const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 4, 8];

const seconds = (project: Project, s: number) => Math.max(1, Math.round(s * fpsValue(project.settings.fps)));

/** Pastes at a place on the timeline instead of the playhead. */
function pasteAt(frame: number): void {
  store.set({ playhead: frame });
  runShortcut('paste');
}

export function openInClipMonitor(clip: Clip): void {
  if (clip.kind !== 'media') return editTitle(clip.id);
  const { project } = store.getState();
  const { from, to } = sourceRange(clip, project.settings.fps);
  const image = project.assets[clip.assetId]?.kind === 'image';
  store.set({
    activeMonitor: 'clip',
    // Of a freeze frame only the place is marked.
    clipMonitor: image ? { assetId: clip.assetId, in: null, out: null }
      : { assetId: clip.assetId, in: from, out: clip.frozen ? null : to },
  });
}

/** A second long, or as long as the shortest clip concerned. */
export function toggleCrossfade(id: Id): void {
  store.edit('Change transition', (p) => {
    const clip = findClip(p, id)?.clip;
    if (!clip) return p;
    if (clip.transitionIn) return ops.setTransition(p, id, null);
    const before = previousClip(p, id);
    const duration = Math.max(1, Math.min(seconds(p, 1), clip.duration, before?.duration ?? Infinity));
    return ops.setTransition(p, id, { type: 'crossfade', duration });
  });
}

function previousClip(project: Project, id: Id): Clip | null {
  const placed = findClip(project, id);
  if (!placed) return null;
  const { clip, track } = placed;
  return track.clips.find((c) => c.start + c.duration === clip.start) ?? null;
}

function linkEntry(project: Project, selection: readonly Id[], clip: Clip): MenuEntry {
  const shared = clip.linkId !== null && withLinks(project, [clip.id]).length > 1;
  if (shared) return { label: 'Unlink clips', run: unlinkSelection };
  return { label: 'Link clips', disabled: selection.length < 2, run: linkSelection };
}

export function clipMenu(clip: Clip, track: Track, frame: number): MenuEntry[] {
  const { project, selection, playhead } = store.getState();
  const { locked } = track;
  const media = clip.kind === 'media' ? clip : null;
  const still = isStill(project, clip);
  const inside = frame > clip.start && frame < clip.start + clip.duration;
  return [
    {
      label: 'Split here', disabled: locked || !inside,
      run: () => store.edit('Split clip', (p) => ops.splitAt(p, { frame, ids: [clip.id] })),
    },
    { label: 'Split at the playhead', keys: keyLabel('split'), disabled: locked, run: () => runShortcut('split') },
    'separator',
    { label: 'Cut', keys: keyLabel('cut'), disabled: locked, run: () => runShortcut('cut') },
    { label: 'Copy', keys: keyLabel('copy'), run: () => runShortcut('copy') },
    { label: 'Paste here', disabled: !hasClipboard(), run: () => pasteAt(frame) },
    { label: 'Delete', keys: keyLabel('delete'), disabled: locked, run: () => runShortcut('delete') },
    { label: 'Delete and close the gap', keys: keyLabel('ripple-delete'), disabled: locked, run: () => runShortcut('ripple-delete') },
    'separator',
    linkEntry(project, selection, clip),
    {
      label: clip.transitionIn ? 'Remove transition' : previousClip(project, clip.id) ? 'Add crossfade with the clip before' : 'Add crossfade at the start',
      disabled: locked, run: () => toggleCrossfade(clip.id),
    },
    {
      label: 'Speed', disabled: locked || media === null || still,
      items: SPEEDS.map((speed) => ({
        label: `${speed * 100}%`, checked: Math.abs((media?.speed ?? 1) - speed) < 0.001,
        run: () => changeSpeed(clip.id, speed),
      })),
    },
    {
      label: 'Reverse', keys: keyLabel('reverse-clip'), disabled: locked || still, checked: media?.reversed === true,
      run: () => setReversed([clip.id], !media?.reversed),
    },
    {
      label: 'Freeze frame', disabled: locked || still || track.kind !== 'video',
      items: [
        {
          label: 'At the playhead', keys: keyLabel('freeze-frame'), disabled: playhead < clip.start || playhead >= clip.start + clip.duration,
          run: () => runShortcut('freeze-frame'),
        },
        { label: 'Hold the first picture', run: () => holdPicture(clip.id, 'first') },
        { label: 'Hold the last picture', run: () => holdPicture(clip.id, 'last') },
      ],
    },
    {
      label: 'Normalise', disabled: soundsOf(project, selection).length === 0,
      items: TARGETS.map(({ value, label }) => ({ label, run: () => void normaliseClips(selection, value) })),
    },
    { label: 'Auto duck…', disabled: soundsOf(project, selection).length === 0, run: () => openDialog('duck') },
    'separator',
    { label: 'Open in the clip monitor', disabled: media === null, run: () => openInClipMonitor(clip) },
    { label: 'Show in bin', disabled: media === null, run: () => media && ui.set({ binSelection: [media.assetId] }) },
  ];
}

export function gapMenu(track: Track | null, frame: number): MenuEntry[] {
  const locked = track?.locked ?? false;
  const picture = track?.kind === 'video' && !locked;
  const inGap = track !== null && track.clips.some((c) => c.start > frame);
  return [
    {
      label: 'Close gap', disabled: locked || !inGap,
      run: () => track && store.edit('Close gap', (p) => ops.closeGap(p, { trackId: track.id, frame })),
    },
    { label: 'Paste here', disabled: !hasClipboard(), run: () => pasteAt(frame) },
    'separator',
    { label: 'Add title here', run: () => addTitle(picture ? track.id : null, frame) },
    { label: 'Add colour here', run: () => { place('Add colour', (p) => ops.placeColor(p, { trackId: picture ? track.id : null, start: frame })); } },
    { label: 'Add subtitle here', run: () => addSubtitle(frame) },
    { label: 'Add marker here', run: () => store.edit('Add marker', (p) => ops.addMarker(p, frame)) },
    'separator',
    { label: 'Select all on this track', disabled: locked || !track?.clips.length, run: () => track && selectTrack(track.id) },
    ...addTrackEntries(),
  ];
}

const selectTrack = (id: Id) => {
  const { project } = store.getState();
  const clips = project.tracks.find((t) => t.id === id)?.clips ?? [];
  store.set({ selection: withLinks(project, clips.map((c) => c.id)) });
};

export const addTrackEntries = (): MenuEntry[] => [
  { label: 'Add video track', run: () => store.edit('Add video track', (p) => ops.addTrack(p, 'video')) },
  { label: 'Add audio track', run: () => store.edit('Add audio track', (p) => ops.addTrack(p, 'audio')) },
];

const insertTrack = (kind: TrackKind, index: number) => () =>
  store.edit(kind === 'video' ? 'Add video track' : 'Add audio track', (p) => ops.addTrack(p, kind, index));

export function trackMenu(track: Track, index: number, rename: () => void): MenuEntry[] {
  const { project } = store.getState();
  const same = (i: number) => project.tracks[i]?.kind === track.kind;
  const all = project.tracks.map((t) => t.id);
  return [
    { label: 'Rename track', run: rename },
    { label: 'Select all on this track', disabled: track.locked || track.clips.length === 0, run: () => selectTrack(track.id) },
    'separator',
    { label: 'Move up', disabled: !same(index - 1), run: () => moveTrack(track.id, index - 1) },
    { label: 'Move down', disabled: !same(index + 1), run: () => moveTrack(track.id, index + 1) },
    { label: 'Add track above', run: insertTrack(track.kind, index) },
    { label: 'Add track below', run: insertTrack(track.kind, index + 1) },
    {
      label: 'Track height', items: [['Small', 30], ['Normal', null], ['Large', 110]].map(([label, height]) => ({
        label: label as string,
        run: () => { setTrackHeights([track.id], height as number | null); saveTrackHeights(); },
      })),
    },
    { label: 'Reset the height of all tracks', run: () => { setTrackHeights(all, null); saveTrackHeights(); } },
    'separator',
    { label: 'Delete track', disabled: track.locked, run: () => removeTrack(track.id) },
  ];
}

export const moveTrack = (id: Id, to: number): void => store.edit('Move track', (p) => ops.moveTrack(p, id, to));

export function removeTrack(id: Id): void {
  store.edit('Delete track', (p) => ops.removeTrack(p, id));
  const { project, selection } = store.getState();
  const left = selection.filter((s) => findClip(project, s));
  if (left.length !== selection.length) store.set({ selection: left });
}
