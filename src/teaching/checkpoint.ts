import type { TeachingCheckpoint } from './playback';

/** One replaceable record; legacy animation storage is never opened or modified. */
export class CheckpointStore {
  private database: Promise<IDBDatabase> | null = null;
  private open(): Promise<IDBDatabase> {
    return this.database ??= new Promise((resolve, reject) => {
      const request = indexedDB.open('fractal-exhibit-teaching', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('checkpoint');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async load(): Promise<unknown> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const request = db.transaction('checkpoint').objectStore('checkpoint').get('latest');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async save(value: TeachingCheckpoint): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('checkpoint', 'readwrite');
      transaction.objectStore('checkpoint').put(value, 'latest');
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  async close(): Promise<void> { (await this.database)?.close(); this.database = null; }
}
