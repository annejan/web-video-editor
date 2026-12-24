import './worker-url';
import type { MediaService } from '../core/contracts';
import type { Id } from '../core/types';
import { openAudio } from './audio-reader';
import { createFrameSource } from './frame-source';
import { expectUnpacked, forget, relink, requestPermissions, restore } from './locate';
import { itemsFromDrop, pickFiles } from './picker';
import { importFiles } from './probe';
import { proxyFacts, removeProxy, useProxies, usesProxy } from './proxies';
import { pruneProxies } from './proxy-files';
import { addRecording, keepRecording } from './recordings';
import { fileOf, getEntry, problemOf, subscribe } from './registry';
import { pruneStored, unmarkArrived, unusedBut } from './storage';
import { thumbnail } from './thumbnails';
import { forgetWaveform, waveform } from './waveforms';

export const media: MediaService = {
  importFiles,
  addRecording,
  keepRecording,
  file: fileOf,
  pickFiles,
  itemsFromDrop,
  restore,
  requestPermissions,
  relink,
  async forget(assetId) {
    await Promise.all([forget(assetId), forgetWaveform(assetId), removeProxy(assetId)]);
  },
  status: (assetId) => getEntry(assetId)?.status ?? 'missing',
  problem: problemOf,
  damage: (assetId) => getEntry(assetId)?.damage ?? [],
  subscribe,
  thumbnail,
  waveform,
  createFrameSource,
  openAudio,
  proxy: proxyFacts,
  removeProxy,
  useProxies,
  usesProxy,
};

/**
 * Frees the browser storage of files that no project uses any more. `keep` must hold the asset ids of ALL stored
 * projects, not only of the open one. What this page brought in stays, but for the assets in `gone`: those of a project
 * that was deleted. Stops as soon as `mayGoOn` says so.
 */
export async function pruneStoredMedia(keep: ReadonlySet<Id>, gone: Iterable<Id>, mayGoOn: () => Promise<boolean>): Promise<void> {
  unmarkArrived(gone);
  const unused = unusedBut(keep, mayGoOn);
  await Promise.all([pruneStored(unused), pruneProxies(unused)]);
}

export { assetOfFile } from './same-file';
export { Delivery } from './delivery';
export { expectUnpacked };
export { findFile, type FoundFile } from './found-file';
export { freeStorage, hasRoom } from './storage';
