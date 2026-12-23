import type { DragEvent } from 'react';
import type { ImportItem } from '../../core/contracts';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import { formatTimecode } from '../../core/time';
import type { Asset, Id, Project } from '../../core/types';
import { media } from '../../media';
import { ASSET_DRAG_TYPE, dragPayload, usableStreams } from '../bin/drag';
import type { AssetDrag, Streams } from '../bin/drag';
import { attempt, toast, ui } from '../components/ui-state';
import { isProjectFile } from '../menu/project-files';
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

function showFileMark(): void {
  const { project } = store.getState();
  const index = nearestTrackIndex(layoutTracks(project.tracks, trackHeights.get()), view.yAt(pointer.y));
  const frame = fileStart();
  setLive({
    gesture: 'drop', dropMark: { frame, trackId: project.tracks[index]?.id ?? null },
    hint: { x: pointer.x, y: pointer.y, text: `Import and place at ${formatTimecode(frame, project.settings.fps)}` },
  });
}

function fileStart(): number {
  const { project } = store.getState();
  const frame = Math.max(0, Math.round(view.frameAt(pointer.x)));
  return Math.max(0, Math.round(createSnapper(project, [])([frame], 0).delta) + frame);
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
  else showFileMark();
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
    const { project } = store.getState();
    const index = nearestTrackIndex(layoutTracks(project.tracks, trackHeights.get()), view.yAt(pointer.y));
    const at = { trackId: project.tracks[index]?.id ?? null, start: fileStart(), mode: pointer.ctrl ? 'insert' as const : 'overwrite' as const };
    endDrop();
    // Before the first await: the browser empties the DataTransfer when this handler returns.
    const items = media.itemsFromDrop(e.dataTransfer);
    attempt('The files could not be imported.', async () => importAndPlace(await items, at));
  }
}

async function importAndPlace(items: ImportItem[], at: { trackId: Id | null; start: number; mode: Mode }): Promise<void> {
  const known = await knownAssets(items);
  const fresh = items.filter((item) => !known.has(item));
  const added = await importFresh(fresh);
  // In the order they were dropped; a file that could not be read leaves no hole.
  const assets = items.flatMap((item) => known.get(item) ?? added.find((a) => a.name === item.file.name && a.size === item.file.size) ?? []);
  if (assets.length === 0) return;
  let made: Id[] = [];
  store.edit(assets.length > 1 ? 'Import and place files' : 'Import and place file', (p) => {
    const next = placeInRow(added.length > 0 ? ops.addAssets(p, added) : p, assets, at);
    made = next.clipIds;
    return next.project;
  });
  if (made.length > 0) store.set({ selection: made });
}

/** Files that are in the bin already are used from there. One that was missing is connected again. */
async function knownAssets(items: ImportItem[]): Promise<Map<ImportItem, Asset>> {
  const known = new Map<ImportItem, Asset>();
  for (const item of items) {
    const { name, size, lastModified } = item.file;
    const asset = Object.values(store.getState().project.assets)
      .find((a) => a.name === name && a.size === size && a.lastModified === lastModified);
    if (!asset) continue;
    if (media.status(asset.id) !== 'ready' && media.status(asset.id) !== 'loading') await media.relink([asset], [item]);
    known.set(item, asset);
  }
  return known;
}

async function importFresh(items: ImportItem[]): Promise<Asset[]> {
  if (items.length === 0) return [];
  ui.set({ importing: { done: 0, total: items.length } });
  try {
    const { assets, errors } = await media.importFiles(items, (done, total) => ui.set({ importing: { done, total } }));
    for (const { name, message } of errors) toast(`${name} was not imported.`, 'error', message);
    return assets;
  } finally {
    ui.set({ importing: null });
  }
}

/** One after the other from the drop position. */
function placeInRow(project: Project, assets: Asset[], at: { trackId: Id | null; start: number; mode: Mode }): Placed {
  let { start } = at;
  const clipIds: Id[] = [];
  for (const asset of assets) {
    const streams = usableStreams(asset);
    if (!streams) {
      toast(`${asset.name} is in the bin, but this browser cannot decode it.`, 'error');
      continue;
    }
    const track = project.tracks.find((t) => t.id === at.trackId);
    const fits = track && !track.locked && (streams === 'both' || streams === track.kind);
    const others = streams === 'both' ? [] : project.tracks.filter((t) => t.kind === streams && !t.locked);
    const nearest = streams === 'video' ? others.at(-1) : others[0];
    const placed = ops.placeAsset(project, placing({ assetId: asset.id }, streams, fits ? track.id : nearest?.id ?? null, start, at.mode));
    ({ project } = placed);
    clipIds.push(...placed.clipIds);
    start += lengthOf(project, placed);
  }
  return { project, clipIds };
}
