import type { ImportItem } from '../../core/contracts';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import { fpsValue } from '../../core/time';
import type { Asset, Id, Track } from '../../core/types';
import { media } from '../../media';
import { proxies } from '../../proxy';
import { nearestRate } from '../components/rates';
import { attempt, toast, ui } from '../components/ui-state';
import { takeSubtitles } from '../subtitles/actions';
import { unsavedRecordings } from '../voice/save';
import { offerProxies } from './proxies';

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

const sameFile = (asset: Asset, file: File): boolean =>
  asset.name === file.name && asset.size === file.size && asset.lastModified === file.lastModified;

/**
 * Adds files to the bin and returns the assets for them, also those that were there already. Files that a
 * missing asset is waiting for are connected to it in place of being added twice.
 */
export async function importItems(files: ImportItem[]): Promise<Id[]> {
  const items = takeSubtitles(files);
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

  const assets = await readFiles(fresh);
  if (assets.length) {
    store.edit(`Import ${plural(assets.length, 'file')}`, (p) => ops.addAssets(p, assets));
    ui.set({ binSelection: assets.map((a) => a.id) });
    if (!before.length) offerSettings(assets);
    offerProxies(assets).catch((error: unknown) => console.warn('The files could not be tried.', error));
  }
  return [...known, ...assets.map((a) => a.id)];
}

/**
 * Reads files for the open project, shows the progress and reports what fails. Reading takes a while: when another
 * project has been opened by then, the files do not belong in it, and the answer is empty.
 */
export async function readFiles(items: ImportItem[]): Promise<Asset[]> {
  const { id, name } = store.getState().project;
  ui.set({ importing: { done: 0, total: items.length } });
  try {
    const { assets, errors } = await media.importFiles(items, (done, total) => ui.set({ importing: { done, total } }));
    for (const e of errors) toast(`${e.name} was not imported.`, 'error', e.message);
    if (store.getState().project.id === id || !assets.length) return assets;
    const what = assets.length === 1 ? `${assets[0]!.name} was` : `${assets.length} files were`;
    toast(`${what} not imported.`, 'error', `Another project was opened in the meantime. Open “${name}” and import again.`);
    for (const asset of assets) void media.forget(asset.id);
    return [];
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
  const { id, settings, tracks } = store.getState().project;
  if (!video || tracks.some((t) => t.clips.length)) return;
  const fps = video.fps > 0 ? nearestRate(video.fps) : settings.fps;
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  const size = { width: even(video.width), height: even(video.height) };
  const sameRate = Math.abs(fpsValue(fps) - fpsValue(settings.fps)) < 0.001;
  if (size.width === settings.width && size.height === settings.height && sameRate) return;
  const name = `${size.width} × ${size.height}, ${Number(fpsValue(fps).toFixed(3))} fps`;
  toast('This video has another size or frame rate than the project.', 'info', undefined, {
    label: `Use ${name}`,
    run: () => store.edit('Project settings', (p) => (p.id === id ? ops.setSettings(p, { ...size, fps }) : p)),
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

/**
 * Removes assets and the clips that use them, except those that a locked track needs. The files themselves are
 * cleaned up later: see `pruneMedia`.
 */
export function removeAssets(ids: Id[]): void {
  const { project } = store.getState();
  const known = ids.flatMap((id) => project.assets[id] ?? []);
  if (!known.length) return;
  store.edit(`Remove ${plural(known.length, 'file')}`, (p) => ids.reduce((q, id) => ops.removeAsset(q, id), p));
  const after = store.getState().project;
  ui.set({ binSelection: ui.getState().binSelection.filter((id) => after.assets[id]) });
  const [removed, kept] = [known.filter((a) => !after.assets[a.id]), known.filter((a) => after.assets[a.id])];
  proxies.cancel(removed.map((a) => a.id));
  if (kept.length) {
    const tracks = project.tracks.filter((t) => t.locked && usesOn(t, kept) > 0).map((t) => t.name).join(' and ');
    toast(`${kept.length === 1 ? `${kept[0]!.name} is` : `${kept.length} files are`} used on a locked track. Unlock ${tracks} first.`, 'error');
  }
  const uses = project.tracks.reduce((n, t) => n + usesOn(t, removed), 0);
  const lost = unsavedRecordings(project).filter((a) => removed.includes(a)).length;
  if (!uses && !lost) return;
  const what = removed.length === 1 ? removed[0]!.name : plural(removed.length, 'file');
  const detail = lost ? `${lost === 1 ? 'A recording is' : `${lost} recordings are`} nowhere else than in this browser, and will be deleted when you leave the editor.` : undefined;
  toast(`Removed ${what}${uses ? ` and ${plural(uses, 'clip')} from the timeline` : ''}.`, 'info', detail, {
    label: 'Undo',
    run() {
      if (store.getState().project === after) store.undo();
      else toast('Something else has changed since then. Go back step by step with Undo in the Edit menu.');
    },
  });
}

const usesOn = (track: Track, assets: Asset[]): number =>
  track.clips.filter((c) => c.kind === 'media' && assets.some((a) => a.id === c.assetId)).length;

export function openInMonitor(id: Id): void {
  const { clipMonitor } = store.getState();
  store.set({
    activeMonitor: 'clip',
    ...(clipMonitor.assetId === id ? {} : { clipMonitor: { assetId: id, in: null, out: null } }),
  });
}
