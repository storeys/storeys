// Key-value storage for cached reads and the write queue.
// IndexedDbStore is the browser default. A desktop shell (Capacitor, Tauri,
// a file: package) passes its own object with the same get/set/delete/keys/clear.
// MemoryStore is that object for tests and for a process that has no IndexedDB.
//
// Atomicity:
// - MemoryStore is one Map in one JavaScript realm. WriteQueue serializes
//   mutations that share that object. A second MemoryStore is a different map.
// - IndexedDbStore is one database name. enqueueItem, listItems, removeItem,
//   and clearItems each run in a single readwrite or readonly transaction, so
//   two connections opened on that name cannot drop each other's append.
//   Cached reads stay ordinary get/set calls; those are last-write-wins.
// - Any other store is atomic for one object in one realm, unless it implements
//   enqueueItem/listItems/removeItem/clearItems itself. That implementation
//   defines the scope (one file, one process, one database).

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

const OUTBOX = 'outbox';

export class IndexedDbStore {
  constructor({ name = 'storeys', storeName = 'kv', version = 2, factory = null } = {}) {
    this.name = name;
    this.storeName = storeName;
    this.version = version;
    this.factory = factory;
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
    const db = await this._database();
    const names = [this.storeName];
    if (db.objectStoreNames.contains(OUTBOX)) names.push(OUTBOX);
    await _transaction(db, names, 'readwrite', (stores) => {
      for (const store of stores) store.clear();
    });
  }

  enqueueItem(queueKey, item) {
    return this._queueTransaction('readwrite', (kv, outbox) => {
      const got = kv.get(queueKey);
      got.onsuccess = () => {
        _copyLegacy(kv, outbox, queueKey, got.result);
        outbox.add(_record(queueKey, item));
      };
      return item;
    });
  }

  listItems(queueKey) {
    return this._queueTransaction('readonly', (kv, outbox) => {
      const items = [];
      const got = kv.get(queueKey);
      got.onsuccess = () => {
        if (Array.isArray(got.result)) {
          for (const item of got.result) items.push(item);
        }
        _eachQueued(outbox, queueKey, (record) => {
          items.push(_publicItem(record));
        });
      };
      return items;
    });
  }

  removeItem(queueKey, id) {
    return this._queueTransaction('readwrite', (kv, outbox) => {
      const got = kv.get(queueKey);
      got.onsuccess = () => {
        if (Array.isArray(got.result)) {
          const next = got.result.filter((item) => item.id !== id);
          if (next.length) kv.put(next, queueKey);
          else kv.delete(queueKey);
        }
        _eachQueued(outbox, queueKey, (record, cursor) => {
          if (record.itemId === id) cursor.delete();
        });
      };
    });
  }

  clearItems(queueKey) {
    return this._queueTransaction('readwrite', (kv, outbox) => {
      kv.delete(queueKey);
      _eachQueued(outbox, queueKey, (_record, cursor) => {
        cursor.delete();
      });
    });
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

  _queueTransaction(mode, run) {
    return this._database().then((db) => _transaction(db, [this.storeName, OUTBOX], mode, (stores) => run(stores[0], stores[1])));
  }

  _database() {
    if (this._db) return Promise.resolve(this._db);
    if (this._opening) return this._opening;
    const factory = this.factory || globalThis.indexedDB;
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
        if (!db.objectStoreNames.contains(OUTBOX)) {
          const outbox = db.createObjectStore(OUTBOX, { keyPath: 'seq', autoIncrement: true });
          outbox.createIndex('queue', 'queue', { unique: false });
        }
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

function _transaction(db, names, mode, run) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, mode);
    let result;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error || tx.error || new Error('The store transaction failed'));
    };
    try {
      result = run(names.map((name) => tx.objectStore(name)));
    } catch (error) {
      fail(error);
      return;
    }
    tx.oncomplete = () => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };
    tx.onerror = () => fail(tx.error);
    tx.onabort = () => fail(tx.error);
  });
}

function _copyLegacy(kv, outbox, queueKey, value) {
  if (!Array.isArray(value) || !value.length) return;
  for (const item of value) outbox.add(_record(queueKey, item));
  kv.delete(queueKey);
}

function _eachQueued(outbox, queueKey, visit) {
  const request = outbox.index('queue').openCursor();
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    if (cursor.value.queue === queueKey) visit(cursor.value, cursor);
    cursor.continue();
  };
}

function _record(queueKey, item) {
  return {
    queue: queueKey,
    itemId: item.id,
    method: item.method,
    path: item.path,
    body: item.body,
    identity: item.identity,
    createdAt: item.createdAt,
  };
}

function _publicItem(record) {
  return {
    id: record.itemId,
    method: record.method,
    path: record.path,
    body: record.body,
    identity: record.identity,
    createdAt: record.createdAt,
  };
}
