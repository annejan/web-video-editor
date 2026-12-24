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
import { pruneStored } from './storage';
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
 * projects, not only of the open one.
 */
export async function pruneStoredMedia(keep: ReadonlySet<Id>): Promise<void> {
  await Promise.all([pruneStored(keep), pruneProxies(keep)]);
}

export { assetOfFile } from './same-file';
export { Delivery } from './delivery';
export { expectUnpacked };
export { findFile, type FoundFile } from './found-file';
export { freeStorage, hasRoom } from './storage';
