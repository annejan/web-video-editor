/** A small promise layer over IndexedDB. All stores use out-of-line keys: idbPut(store, key, value). */

const DB_NAME = 'vidr-editor';
const DB_VERSION = 1;

/** projects: saved projects by id. handles: file handles by asset id. waveforms: peaks by asset id. */
const STORES = ['projects', 'handles', 'waveforms'] as const;
export type StoreName = (typeof STORES)[number];

let connection: Promise<IDBDatabase> | null = null;

/** One shared connection. A failure is not remembered, so the next call tries again. */
export function openDb(): Promise<IDBDatabase> {
  if (connection) return connection;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('This browser does not allow storage for this page (IndexedDB is not available).'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      for (const name of STORES) {
        if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      const forget = () => {
        if (connection === opening) connection = null;
      };
      // A newer version of the app in another tab has to be able to upgrade the database.
      db.onversionchange = () => {
        db.close();
        forget();
      };
      db.onclose = forget;
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error('The browser storage could not be opened.'));
  });
  connection = opening;
  opening.catch(() => {
    if (connection === opening) connection = null;
  });
  return opening;
}

/** Runs `work` in one transaction and resolves with the request's result once everything is on disk. */
export async function idbTransaction<T>(
  store: StoreName,
  mode: IDBTransactionMode,
  work: (objects: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const request = work(tx.objectStore(store));
    tx.oncomplete = () => resolve(request ? request.result : undefined);
    const fail = () => reject(tx.error ?? new Error('The browser storage failed.'));
    tx.onerror = fail;
    tx.onabort = fail;
  });
}

export function idbGet<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
  return idbTransaction<T>(store, 'readonly', (s) => s.get(key));
}

export async function idbPut(store: StoreName, key: IDBValidKey, value: unknown): Promise<void> {
  await idbTransaction(store, 'readwrite', (s) => s.put(value, key));
}

export async function idbDelete(store: StoreName, key: IDBValidKey): Promise<void> {
  await idbTransaction(store, 'readwrite', (s) => s.delete(key));
}

export async function idbGetAll<T>(store: StoreName): Promise<T[]> {
  return (await idbTransaction<T[]>(store, 'readonly', (s) => s.getAll())) ?? [];
}

export async function idbGetAllKeys(store: StoreName): Promise<IDBValidKey[]> {
  return (await idbTransaction(store, 'readonly', (s) => s.getAllKeys())) ?? [];
}
