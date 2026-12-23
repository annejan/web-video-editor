import type { DragEvent } from 'react';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import { formatTimecode } from '../../core/time';
import type { Id, Project } from '../../core/types';
import { ASSET_DRAG_TYPE, dragPayload, usableStreams } from '../bin/drag';
import type { AssetDrag, Streams } from '../bin/drag';
import { toast } from '../components/ui-state';
import { isProjectFile } from '../menu/project-files';
import { dropFiles, showFileMark } from './file-drop';
import { layoutTracks, nearestTrackIndex, trackHeights } from './layout';
import { clearLive, live, setLive } from './live';
import { createSnapper } from './snapping';
import { view } from './view';

type Mode = 'overwrite' | 'insert';

interface Placed {
  project: Project;
  clipIds: Id[];
}

/** One drag of an asset over the timeline: what does not change while it moves. */
interface Session {
  project: Project;
  payload: AssetDrag;
  streams: Streams;
  /** Frames the clip will have. */
  duration: number;
  snap: ReturnType<typeof createSnapper>;
  /** What is on the screen. */
  last: { key: string; mode: Mode; placed: Placed } | null;
}

let session: Session | null = null;
let scrollTimer = 0;
let pointer = { x: 0, y: 0, ctrl: false };

const fileDrag = (e: DragEvent) => e.dataTransfer.types.includes('Files');

/** The track a drop goes to: pictures on a video track, sound on an audio track. Undefined = not possible here. */
function targetTrack(project: Project, streams: Streams, y: number): Id | null | undefined {
  if (project.tracks.length === 0) return null;
  const under = project.tracks[nearestTrackIndex(layoutTracks(project.tracks, trackHeights.get()), y)]!;
  const kind = streams === 'both' ? under.kind : streams;
  if (under.kind === kind) return under.locked ? undefined : under.id;
  const others = project.tracks.filter((t) => t.kind === kind);
  // The closest one: video tracks lie above the audio tracks.
  const nearest = kind === 'video' ? others.at(-1) : others[0];
  if (!nearest) return null;
  return nearest.locked ? undefined : nearest.id;
}

function placing(payload: AssetDrag, streams: Streams, trackId: Id | null, start: number, mode: Mode) {
  const { assetId, sourceIn, sourceOut } = payload;
  return {
    assetId, trackId, start, mode, streams,
    ...(sourceIn === undefined ? {} : { sourceIn }),
    ...(sourceOut === undefined ? {} : { sourceOut }),
  };
}

function lengthOf(project: Project, placed: Placed): number {
  for (const track of project.tracks) for (const clip of track.clips) if (clip.id === placed.clipIds[0]) return clip.duration;
  return 1;
}

function openSession(payload: AssetDrag): Session | null {
  const { project } = store.getState();
  if (session?.project === project && session.payload === payload) return session;
  const asset = project.assets[payload.assetId];
  const usable = asset ? usableStreams(asset) : null;
  if (!usable) return null;
  const wanted = payload.streams ?? 'both';
  if (wanted !== 'both' && usable !== 'both' && wanted !== usable) return null;
  const streams = wanted === 'both' ? usable : wanted;
  const trial = ops.placeAsset(project, placing(payload, streams, null, 0, 'overwrite'));
  session = { project, payload, streams, duration: lengthOf(trial.project, trial), snap: createSnapper(project, []), last: null };
  return session;
}

/** Shows the project as it will be after the drop. Returns that result, or null when nothing can land here. */
function preview(): Placed | null {
  if (!session) return null;
  const { project, payload, streams, duration, snap } = session;
  const trackId = targetTrack(project, streams, view.yAt(pointer.y));
  if (trackId === undefined) {
    session.last = null;
    if (live.get().gesture === 'drop') clearLive();
    return null;
  }
  const wanted = Math.max(0, Math.round(view.frameAt(pointer.x)));
  const snapped = snap([0, duration], wanted);
  const start = Math.max(0, Math.round(snapped.delta));
  const mode: Mode = pointer.ctrl ? 'insert' : 'overwrite';
  const key = `${trackId}|${start}|${mode}`;
  if (session.last?.key !== key) {
    session.last = { key, mode, placed: ops.placeAsset(project, placing(payload, streams, trackId, start, mode)) };
  }
  const { placed } = session.last;
  setLive({
    gesture: 'drop', preview: placed.project, ghosts: new Set(placed.clipIds), snap: start === snapped.delta ? snapped.snappedTo : null,
    hint: { x: pointer.x, y: pointer.y, text: `${mode === 'insert' ? 'Insert' : 'Overwrite'} at ${formatTimecode(start, project.settings.fps)}` },
  });
  return placed;
}

function scrollAtEdges(): void {
  scrollTimer = 0;
  const left = view.lanes?.getBoundingClientRect().left ?? 0;
  const x = pointer.x - left;
  const speed = x < 30 ? -10 : x > view.width - 30 ? 10 : 0;
  if (live.get().gesture !== 'drop') return;
  if (speed) {
    const before = view.scroll;
    view.scrollBy(speed);
    if (view.scroll !== before && session) preview();
  }
  scrollTimer = requestAnimationFrame(scrollAtEdges);
}

export function onDragOver(e: DragEvent): void {
  const payload = dragPayload.current;
  const known = payload !== null && e.dataTransfer.types.includes(ASSET_DRAG_TYPE);
  if (!known && !fileDrag(e)) return;
  e.preventDefault();
  pointer = { x: e.clientX, y: e.clientY, ctrl: e.ctrlKey || e.metaKey };
  let possible = true;
  if (known) possible = openSession(payload) !== null && preview() !== null;
  else showFileMark(e, pointer);
  e.dataTransfer.dropEffect = possible ? 'copy' : 'none';
  scrollTimer ||= requestAnimationFrame(scrollAtEdges);
}

/** Also ends a drag that was cancelled with Escape: the browser then reports that the pointer has left. */
export function onDragLeave(e: DragEvent): void {
  const next = e.relatedTarget;
  if (next instanceof Node && e.currentTarget.contains(next)) return;
  endDrop();
}

export function endDrop(): void {
  session = null;
  cancelAnimationFrame(scrollTimer);
  scrollTimer = 0;
  if (live.get().gesture === 'drop') clearLive();
}

export function onDrop(e: DragEvent): void {
  pointer = { x: e.clientX, y: e.clientY, ctrl: e.ctrlKey || e.metaKey };
  const payload = dragPayload.current;
  if (payload && e.dataTransfer.types.includes(ASSET_DRAG_TYPE)) {
    e.preventDefault();
    e.stopPropagation();
    const start = openSession(payload);
    // What was shown is what lands, also when the pointer has moved a little since.
    if (start && !start.last) preview();
    const last = start?.last;
    endDrop();
    if (!start || !last) {
      const asset = store.getState().project.assets[payload.assetId];
      if (asset && !usableStreams(asset)) toast(`${asset.name} cannot be used: this browser cannot decode it.`, 'error');
      return;
    }
    store.edit(last.mode === 'insert' ? 'Insert clip' : 'Place clip', (p) => (p === start.project ? last.placed.project : p));
    store.set({ selection: last.placed.clipIds });
  } else if (fileDrag(e)) {
    const [first] = e.dataTransfer.files;
    if (first && e.dataTransfer.files.length === 1 && isProjectFile(first)) {
      // The window opens it.
      endDrop();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    endDrop();
    dropFiles(e, pointer);
  }
}
