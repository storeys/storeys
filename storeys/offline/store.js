// Key-value storage for cached reads and the write queue.
// IndexedDbStore is the browser default. A desktop shell (Capacitor, Tauri,
// a file: package) passes its own object with the same get/set/delete/keys/clear.
// MemoryStore is that object for tests and for a process that has no IndexedDB.

export class MemoryStore {
  constructor() {
    this.map = new Map();
  }

  async get(key) {
    if (!this.map.has(key)) return null;
    return structuredClone(this.map.get(key));
  }

  async set(key, value) {
    this.map.set(key, structuredClone(value));
  }

  async delete(key) {
    this.map.delete(key);
  }

  async keys(prefix = '') {
    return [...this.map.keys()].filter((key) => String(key).startsWith(prefix));
  }

  async clear() {
    this.map.clear();
  }
}

export class IndexedDbStore {
  constructor({ name = 'storeys', storeName = 'kv', version = 1 } = {}) {
    this.name = name;
    this.storeName = storeName;
    this.version = version;
    this._db = null;
    this._opening = null;
  }

  async get(key) {
    const value = await this._request('readonly', (store) => store.get(key));
    return value === undefined ? null : value;
  }

  async set(key, value) {
    await this._request('readwrite', (store) => store.put(value, key));
  }

  async delete(key) {
    await this._request('readwrite', (store) => store.delete(key));
  }

  async keys(prefix = '') {
    const all = await this._request('readonly', (store) => store.getAllKeys());
    return (all || []).filter((key) => String(key).startsWith(prefix));
  }

  async clear() {
    await this._request('readwrite', (store) => store.clear());
  }

  async _request(mode, run) {
    const db = await this._database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.storeName, mode);
      const request = run(tx.objectStore(this.storeName));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  _database() {
    if (this._db) return Promise.resolve(this._db);
    if (this._opening) return this._opening;
    const factory = globalThis.indexedDB;
    if (!factory) {
      return Promise.reject(new Error(
        'IndexedDbStore needs IndexedDB. Pass a MemoryStore, or a desktop store with get/set/delete/keys/clear.',
      ));
    }
    this._opening = new Promise((resolve, reject) => {
      const open = factory.open(this.name, this.version);
      open.onupgradeneeded = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains(this.storeName)) db.createObjectStore(this.storeName);
      };
      open.onsuccess = () => {
        this._db = open.result;
        resolve(this._db);
      };
      open.onerror = () => reject(open.error);
    });
    return this._opening;
  }
}
