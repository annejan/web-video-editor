import type { ImportItem } from '../../core/contracts';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import { fpsValue } from '../../core/time';
import type { Asset, Id } from '../../core/types';
import { media } from '../../media';
import { nearestRate } from '../components/rates';
import { attempt, toast, ui } from '../components/ui-state';

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

const sameFile = (asset: Asset, file: File): boolean =>
  asset.name === file.name && asset.size === file.size && asset.lastModified === file.lastModified;

/**
 * Adds files to the bin and returns the assets for them, also those that were there already. Files that a
 * missing asset is waiting for are connected to it in place of being added twice.
 */
export async function importItems(items: ImportItem[]): Promise<Id[]> {
  if (!items.length) return [];
  const before = Object.values(store.getState().project.assets);
  const lost = before.filter((a) => media.status(a.id) === 'missing' || media.status(a.id) === 'needs-permission');
  const relinked = lost.length ? await relinkSame(lost, items) : [];

  const known: Id[] = [];
  const fresh = items.filter(({ file }) => {
    const same = before.find((a) => sameFile(a, file));
    if (same) known.push(same.id);
    return !same;
  });
  if (relinked.length) toast(`Found ${plural(relinked.length, 'missing file')} again.`);
  const already = known.filter((id) => !relinked.includes(id)).length;
  if (already) toast(`${plural(already, 'file is', 'files are')} already in the bin.`);
  if (!fresh.length) return known;

  ui.set({ importing: { done: 0, total: fresh.length } });
  try {
    const { assets, errors } = await media.importFiles(fresh, (done, total) => ui.set({ importing: { done, total } }));
    if (assets.length) {
      store.edit(`Import ${plural(assets.length, 'file')}`, (p) => ops.addAssets(p, assets));
      ui.set({ binSelection: assets.map((a) => a.id) });
      if (!before.length) offerSettings(assets);
    }
    for (const e of errors) toast(`${e.name} was not imported.`, 'error', e.message);
    return [...known, ...assets.map((a) => a.id)];
  } finally {
    ui.set({ importing: null });
  }
}

/** Only exact matches: a file dropped on the bin is not meant for a lost one that merely has the same name. */
async function relinkSame(lost: Asset[], items: ImportItem[]): Promise<Id[]> {
  const exact = items.filter(({ file }) => lost.some((a) => a.name === file.name && a.size === file.size));
  return exact.length ? media.relink(lost.filter((a) => exact.some(({ file }) => a.name === file.name && a.size === file.size)), exact) : [];
}

/** The first video decides nothing by itself, but its size and speed are usually what the project should have. */
function offerSettings(assets: Asset[]): void {
  const video = assets.find((a) => a.kind === 'video')?.video;
  const { settings, tracks } = store.getState().project;
  if (!video || tracks.some((t) => t.clips.length)) return;
  const fps = video.fps > 0 ? nearestRate(video.fps) : settings.fps;
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  const size = { width: even(video.width), height: even(video.height) };
  const sameRate = Math.abs(fpsValue(fps) - fpsValue(settings.fps)) < 0.001;
  if (size.width === settings.width && size.height === settings.height && sameRate) return;
  const name = `${size.width} × ${size.height}, ${Number(fpsValue(fps).toFixed(3))} fps`;
  toast('This video has another size or frame rate than the project.', 'info', undefined, {
    label: `Use ${name}`,
    run: () => store.edit('Project settings', (p) => ops.setSettings(p, { ...size, fps })),
  });
}

/** Call from a click: the browser opens its file window only then. */
export const pickAndImport = (): void => attempt('The files could not be imported.', async () => importItems(await media.pickFiles()));

export const pickAndRelink = (assets: Asset[]): void => attempt('The files could not be connected.', async () => {
  const items = await media.pickFiles();
  if (!items.length) return;
  const found = await media.relink(assets, items);
  if (!found.length) toast('None of these files matches what is missing.', 'error', 'The name or the size must be the same as before.');
  else if (found.length < assets.length) toast(`Found ${found.length} of ${plural(assets.length, 'file')}.`);
  else toast(found.length === 1 ? 'The file is connected again.' : `All ${found.length} files are connected again.`);
});

export const reconnect = (): void => attempt('The files could not be opened again.', () => media.requestPermissions());

/** Removes assets and the clips that use them. The files themselves are cleaned up later: see `pruneMedia`. */
export function removeAssets(ids: Id[]): void {
  const { project, clipMonitor } = store.getState();
  const names = ids.flatMap((id) => project.assets[id]?.name ?? []);
  if (!names.length) return;
  const wanted = new Set(ids);
  const uses = project.tracks.flatMap((t) => t.clips).filter((c) => c.kind === 'media' && wanted.has(c.assetId)).length;
  if (clipMonitor.assetId && wanted.has(clipMonitor.assetId)) store.set({ clipMonitor: { assetId: null, in: null, out: null } });
  store.edit(`Remove ${plural(names.length, 'file')}`, (p) => ids.reduce((q, id) => ops.removeAsset(q, id), p));
  ui.set({ binSelection: ui.getState().binSelection.filter((id) => !wanted.has(id)) });
  if (uses) {
    const after = store.getState().project;
    const undo = () => {
      if (store.getState().project === after) store.undo();
      else toast('Something else has changed since then. Go back step by step with Undo in the Edit menu.');
    };
    toast(`Removed ${names.length === 1 ? names[0] : plural(names.length, 'file')} and ${plural(uses, 'clip')} from the timeline.`, 'info', undefined,
      { label: 'Undo', run: undo });
  }
}

export function openInMonitor(id: Id): void {
  const { clipMonitor } = store.getState();
  store.set({
    activeMonitor: 'clip',
    ...(clipMonitor.assetId === id ? {} : { clipMonitor: { assetId: id, in: null, out: null } }),
  });
}
