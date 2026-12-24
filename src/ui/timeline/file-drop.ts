import type { DragEvent } from 'react';
import type { ImportItem } from '../../core/contracts';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import { formatTimecode } from '../../core/time';
import type { Asset, Id, Project } from '../../core/types';
import { media } from '../../media';
import { usableStreams } from '../bin/drag';
import type { Streams } from '../bin/drag';
import { clipIndex } from '../components/clips';
import type { PlacedClip } from '../components/clips';
import { attempt, toast, ui } from '../components/ui-state';
import { takeSubtitles } from '../subtitles/actions';
import { layoutTracks, nearestTrackIndex, trackHeights } from './layout';
import { setLive } from './live';
import { createSnapper } from './snapping';
import { view } from './view';

/** Files from outside the browser that are dropped on the timeline. What is in them is only known after they are read. */

interface Pointer {
  x: number;
  y: number;
  ctrl: boolean;
}

/** What the user dropped on: the project as it was, and the place that was pointed at. */
interface Target {
  project: Project;
  trackId: Id | null;
  start: number;
  mode: 'overwrite' | 'insert';
}

function targetAt(pointer: Pointer): Target {
  const { project } = store.getState();
  const index = nearestTrackIndex(layoutTracks(project.tracks, trackHeights.get()), view.yAt(pointer.y));
  const frame = Math.max(0, Math.round(view.frameAt(pointer.x)));
  const start = Math.max(0, Math.round(createSnapper(project, [])([frame], 0).delta) + frame);
  return { project, trackId: project.tracks[index]?.id ?? null, start, mode: pointer.ctrl ? 'insert' : 'overwrite' };
}

/**
 * The track a file goes to when the pointer is on `trackId`: the closest unlocked one that can take it. Null when there is
 * none; a new track is then made. A file with picture and sound can go to either kind.
 */
export function landingTrack({ tracks }: Project, streams: Streams, trackId: Id | null): Id | null {
  const pointed = tracks.findIndex((t) => t.id === trackId);
  const kind = streams === 'both' ? tracks[pointed]?.kind : streams;
  let best = -1;
  tracks.forEach((track, i) => {
    if (track.kind === kind && !track.locked && (best < 0 || Math.abs(i - pointed) < Math.abs(best - pointed))) best = i;
  });
  return tracks[best]?.id ?? null;
}

/** While files hang over the page the browser tells their type and nothing else. A video may turn out to have no sound. */
function streamsOf(dt: DataTransfer): Streams {
  const type = dt.items[0]?.type ?? '';
  return type.startsWith('audio/') ? 'audio' : type.startsWith('image/') ? 'video' : 'both';
}

export function showFileMark(e: DragEvent, pointer: Pointer): void {
  const { project, trackId, start, mode } = targetAt(pointer);
  if (/subrip|vtt/.test(e.dataTransfer.items[0]?.type ?? '')) {
    setLive({ gesture: 'drop', dropMark: null, hint: { x: pointer.x, y: pointer.y, text: 'Import subtitles' } });
    return;
  }
  setLive({
    gesture: 'drop', dropMark: { frame: start, trackId: landingTrack(project, streamsOf(e.dataTransfer), trackId) },
    hint: { x: pointer.x, y: pointer.y, text: `Import and ${mode} at ${formatTimecode(start, project.settings.fps)}` },
  });
}

/** Call synchronously in the handler of the drop: the browser empties the DataTransfer when it returns. */
export function dropFiles(e: DragEvent, pointer: Pointer): void {
  const target = targetAt(pointer);
  const items = media.itemsFromDrop(e.dataTransfer);
  attempt('The files could not be imported.', async () =>
    importAndPlace(takeSubtitles(await items), target));
}

async function importAndPlace(items: ImportItem[], target: Target): Promise<void> {
  const gone = () => store.getState().project.id !== target.project.id;
  const known = gone() ? null : await knownAssets(items);
  const added = known && !gone() ? await importFresh(items.filter((item) => !known.has(item))) : [];
  if (!known || gone()) {
    toast('The dropped files were not added, because another project was opened.', 'error', `Open ${target.project.name} and drop them again.`);
    return;
  }
  // In the order they were dropped; a file that could not be read leaves no hole.
  const assets = items.flatMap((item) => known.get(item) ?? added.find((a) => a.name === item.file.name && a.size === item.file.size) ?? []);
  if (assets.length === 0) return;
  let made: Id[] = [];
  let changed = false;
  store.edit(assets.length > 1 ? 'Import and place files' : 'Import and place file', (p) => {
    const withAssets = added.length > 0 ? ops.addAssets(p, added) : p;
    const next = placeInRow(withAssets, assets, target);
    changed = hasChanged(target, p, next.project, assets);
    if (changed) return withAssets;
    made = next.clipIds;
    return next.project;
  });
  if (changed) toast('The dropped files are in the bin only.', 'info', 'The timeline was changed at that place while they were read.');
  else if (made.length > 0) store.set({ selection: made });
}

/**
 * Whether placing the files does something else than the user saw when dropping them: they go to another track, or they
 * overwrite clips that were not there.
 */
export function hasChanged(target: Target, now: Project, next: Project, assets: readonly Asset[]): boolean {
  const lands = (p: Project, asset: Asset) => landingTrack(p, usableStreams(asset) ?? 'both', target.trackId);
  if (assets.some((a) => lands(target.project, a) !== lands(now, a))) return true;
  if (target.mode === 'insert') return false;
  const before = clipIndex(target.project);
  const after = clipIndex(next);
  return [...clipIndex(now)].some(([id, placed]) => !samePlace(placed, after.get(id)) && !samePlace(placed, before.get(id)));
}

const samePlace = (a: PlacedClip, b: PlacedClip | undefined): boolean =>
  b !== undefined && a.track.id === b.track.id && a.clip.start === b.clip.start && a.clip.duration === b.clip.duration;

/** Files that are in the bin already are used from there. One that was missing is connected again. */
async function knownAssets(items: ImportItem[]): Promise<Map<ImportItem, Asset>> {
  const known = new Map<ImportItem, Asset>();
  const assets = Object.values(store.getState().project.assets);
  for (const item of items) {
    const { name, size, lastModified } = item.file;
    const asset = assets.find((a) => a.name === name && a.size === size && a.lastModified === lastModified);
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
function placeInRow(project: Project, assets: Asset[], { trackId, start, mode }: Target): { project: Project; clipIds: Id[] } {
  const clipIds: Id[] = [];
  let at = start;
  for (const asset of assets) {
    const streams = usableStreams(asset);
    if (!streams) {
      toast(`${asset.name} is in the bin, but this browser cannot decode it.`, 'error');
      continue;
    }
    const placed = ops.placeAsset(project, { assetId: asset.id, trackId: landingTrack(project, streams, trackId), start: at, mode, streams });
    ({ project } = placed);
    clipIds.push(...placed.clipIds);
    at += clipIndex(project).get(placed.clipIds[0] ?? '')?.clip.duration ?? 0;
  }
  return { project, clipIds };
}
