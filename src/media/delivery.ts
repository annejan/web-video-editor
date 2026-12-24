import type { Asset, Id } from '../core/types';
import { idbTransaction } from '../persist/db';
import { MediaError } from './errors';
import { attachFile, getEntry } from './registry';
import { askForPersistence, delivered, mediaFolder, openStoredCopy, removeCopy, type StoredFile } from './storage';

/**
 * Files that come together with a project and become the browser's own copies: all of them or none. Until `complete` has
 * written the records about them they are only left-over files, which the next start of the editor deletes.
 */
export class Delivery {
  private readonly records: (StoredFile & { kind: 'copy' })[] = [];
  private readonly ids: Id[] = [];

  /** Takes the content of one file. Fails as `content` does, or when the browser cannot store it. */
  async add(asset: Asset, size: number, content: AsyncIterable<Uint8Array<ArrayBuffer>>): Promise<void> {
    const folder = await mediaFolder(true);
    if (!folder) throw new MediaError('This browser, or this private window, does not let the page store files.');
    void askForPersistence();
    delivered.add(asset.id);
    this.ids.push(asset.id);
    const target = await folder.getFileHandle(asset.id, { create: true });
    if (typeof target.createWritable !== 'function') throw new MediaError('This browser does not let the page store files.');
    const writable = await target.createWritable();
    try {
      for await (const piece of content) await writable.write(piece);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => {});
      throw error;
    }
    if ((await target.getFile()).size !== size) throw new MediaError(`“${asset.name}” could not be stored completely.`);
    this.records.push({
      assetId: asset.id, name: asset.name, size, lastModified: asset.lastModified, kind: 'copy',
      // The import writes this for a picture of which the browser did not know the type.
      type: asset.mime === 'image/*' ? '' : asset.mime,
    });
  }

  /** From now on the files are found by their assets. Call `release` once a project has these. */
  async complete(): Promise<void> {
    if (this.records.length === 0) return;
    await idbTransaction('handles', 'readwrite', (objects) => {
      for (const record of this.records) objects.put(record, record.assetId);
    });
    for (const record of this.records) {
      // Known in this session, with a file that could not be read or was not stored.
      const entry = getEntry(record.assetId);
      const file = entry && await openStoredCopy(record);
      if (file) attachFile(entry.asset, file, null);
    }
  }

  release(): void {
    for (const id of this.ids) delivered.delete(id);
  }

  async abandon(): Promise<void> {
    await Promise.all(this.ids.map(removeCopy));
    this.release();
  }
}
