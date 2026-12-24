import { useSyncExternalStore } from 'react';
import { store } from '../../core/store';
import type { Asset, Id } from '../../core/types';
import { media } from '../../media';
import { canHaveProxy, expectedSize, proxies, type ProxyJob } from '../../proxy';
import { isHeavy, mayBeHeavy } from '../../proxy/heavy';
import { formatBytes } from '../components/format';
import type { MenuEntry } from '../components/Menu';
import { writeStored } from '../components/stored';
import { attempt, toast, ui } from '../components/ui-state';

/** Small copies of heavy videos for the preview: making them, removing them, and the switch for all. */

export const useProxyJobs = (): readonly ProxyJob[] => useSyncExternalStore(proxies.subscribe, proxies.jobs);
export const useProxyJob = (id: Id): ProxyJob | undefined =>
  useSyncExternalStore(proxies.subscribe, () => proxies.jobs().find((job) => job.asset.id === id));
/** Bytes of the asset's proxy; null without one. */
export const useProxySize = (id: Id): number | null => useSyncExternalStore(media.subscribe, () => media.proxy(id)?.bytes ?? null);

export function previewWithProxies(on: boolean): void {
  writeStored('proxies', on);
  ui.set({ proxies: on });
  media.useProxies(on);
}

/** Proxies that were made since the queue was empty. */
let made: Asset[] = [];

/** Call once, before the editor is shown. */
export function setUpProxies(): void {
  media.useProxies(ui.getState().proxies);
  proxies.onEnd = (asset, outcome, left) => {
    if (outcome.type === 'failed') toast(`There is no proxy of ${asset.name}.`, 'error', outcome.message);
    if (outcome.type === 'made') made.push(asset);
    if (left > 0 || made.length === 0) return;
    const what = made.length === 1 ? `The proxy of ${made[0]!.name} is` : `${made.length} proxies are`;
    toast(`${what} ready.`, 'info', ui.getState().proxies ? undefined : 'The preview does not use proxies: switch that on in the View menu.');
    made = [];
  };
  let { project } = store.getState();
  store.subscribe(() => {
    const before = project;
    ({ project } = store.getState());
    if (project.assets === before.assets || project.id !== before.id) return;
    // Removed, or its import was undone.
    const gone = proxies.jobs().filter(({ asset: { id } }) => before.assets[id] && !project.assets[id]);
    if (gone.length > 0) proxies.cancel(gone.map(({ asset }) => asset.id));
  });
}

/** Entries for the menu of a file in the bin, or of several that are selected. */
export function proxyMenu(assets: readonly Asset[]): MenuEntry[] {
  const videos = assets.filter(canHaveProxy);
  if (videos.length === 0) return [];
  const jobs = proxies.jobs();
  const inHand = videos.filter(({ id }) => jobs.some((job) => job.asset.id === id));
  const having = videos.filter(({ id }) => media.proxy(id));
  const without = videos.filter((asset) => !inHand.includes(asset) && !having.includes(asset));
  // Those that are not found or not open yet are left out.
  const ready = without.filter(({ id }) => media.status(id) === 'ready');
  const next = ready.length > 0 ? ready : without;
  const name = (n: number): string => (assets.length === 1 ? 'proxy' : n === 1 ? 'one proxy' : `${n} proxies`);
  const size = (bytes: number): string => `(${formatBytes(bytes)})`;
  return [
    ...(without.length > 0 ? [{
      label: `Make ${name(next.length)} (about ${formatBytes(expectedSize(next))})`, disabled: ready.length === 0, run: () => proxies.make(ready),
    }] : []),
    ...(inHand.length > 0 ? [{ label: `Stop making ${name(inHand.length)}`, run: () => proxies.cancel(inHand.map(({ id }) => id)) }] : []),
    ...(having.length > 0 ? [{
      label: `Remove ${name(having.length)} ${size(having.reduce((sum, { id }) => sum + (media.proxy(id)?.bytes ?? 0), 0))}`,
      run: () => attempt('The proxy could not be removed.', () => Promise.all(having.map(({ id }) => media.removeProxy(id)))),
    }] : []),
    'separator',
  ];
}

/** Tries how fast this computer decodes new files, and offers proxies for the heavy ones. Asks once, and makes none by itself. */
export async function offerProxies(assets: readonly Asset[]): Promise<void> {
  const heavy: Asset[] = [];
  for (const asset of assets) {
    if (!ui.getState().proxies || !canHaveProxy(asset) || !mayBeHeavy(asset)) continue;
    const file = await media.file(asset.id);
    const weight = file && await proxies.weigh(file);
    if (weight && isHeavy(weight)) heavy.push(asset);
  }
  const { project } = store.getState();
  const wanted = heavy.filter(({ id }) => project.assets[id] && !media.proxy(id));
  if (wanted.length === 0) return;
  const [first] = wanted;
  const one = wanted.length === 1;
  toast(
    one ? `${first!.name} is heavy for this computer, so the preview may stutter.` : `${wanted.length} files are heavy for this computer, so the preview may stutter.`,
    'info',
    `A proxy is a small copy for the preview. ${one ? 'It takes' : 'Together they take'} about ${formatBytes(expectedSize(wanted))} in this browser. The export always uses the original.`,
    { label: one ? 'Make proxy' : `Make ${wanted.length} proxies`, run: () => proxies.make(wanted.filter(({ id }) => store.getState().project.assets[id])) },
  );
}
