import type { Id } from '../core/types';
import { noteName, proxyFolder, type ProxyNote } from '../media/proxy-files';
import { StoreTarget } from './store-target';

/** Makes the proxy count, once its video is complete. */
export async function writeNote(assetId: Id, note: ProxyNote): Promise<void> {
  const folder = await proxyFolder(true);
  if (!folder) throw new Error('The folder for proxies is gone.');
  try {
    const file = await StoreTarget.open(folder, noteName(assetId));
    try {
      file.write(new TextEncoder().encode(JSON.stringify(note)), 0);
      file.finish();
    } finally {
      file.close();
    }
  } catch (error) {
    await folder.removeEntry(noteName(assetId)).catch(() => undefined);
    throw error;
  }
}
