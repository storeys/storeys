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
//   claimItem writes the lease in that same transaction. A connection closes
//   itself on versionchange. If an older connection stays open, open fires
//   blocked and rejects with BlockedError after upgradeTimeout.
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

export class IndexedDbStore extends EventTarget {
  constructor({
    name = 'storeys',
    storeName = 'kv',
    version = 2,
    factory = null,
    upgradeTimeout = 4000,
  } = {}) {
    super();
    this.name = name;
    this.storeName = storeName;
    this.version = version;
    this.factory = factory;
    this.upgradeTimeout = upgradeTimeout;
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

  claimItem(queueKey, id, { owner, expires, now }) {
    return this._queueTransaction('readwrite', (kv, outbox) => {
      const box = { state: 'missing', item: null };
      const got = kv.get(queueKey);
      got.onsuccess = () => {
        if (Array.isArray(got.result)) {
          const found = got.result.find((item) => item.id === id);
          if (found && _claimRecord(found, owner, expires, now)) {
            box.state = 'ok';
            box.item = _publicItem(found);
            kv.put(got.result, queueKey);
          } else if (found) box.state = 'held';
        }
        _eachQueued(outbox, queueKey, (record, cursor) => {
          if (record.itemId !== id) return;
          if (!_claimRecord(record, owner, expires, now)) {
            box.state = 'held';
            return;
          }
          cursor.update(record);
          box.state = 'ok';
          box.item = _publicItem(record);
        });
      };
      return box;
    });
  }

  releaseClaim(queueKey, id, owner) {
    return this._queueTransaction('readwrite', (kv, outbox) => {
      const got = kv.get(queueKey);
      got.onsuccess = () => {
        if (Array.isArray(got.result)) {
          let changed = false;
          for (const item of got.result) {
            if (item.id === id && item.claim?.owner === owner) {
              delete item.claim;
              changed = true;
            }
          }
          if (changed) kv.put(got.result, queueKey);
        }
        _eachQueued(outbox, queueKey, (record, cursor) => {
          if (record.itemId === id && record.claim?.owner === owner) {
            delete record.claim;
            cursor.update(record);
          }
        });
      };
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
    let settled = false;
    const opening = new Promise((resolve, reject) => {
      const open = factory.open(this.name, this.version);
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this._opening = null;
        reject(_blockedError(this.name));
      }, this.upgradeTimeout);
      const finish = (fn) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      open.onblocked = () => {
        this.dispatchEvent(new CustomEvent('blocked', {
          detail: { name: this.name, version: this.version },
        }));
      };
      open.onupgradeneeded = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains(this.storeName)) db.createObjectStore(this.storeName);
        if (!db.objectStoreNames.contains(OUTBOX)) {
          const outbox = db.createObjectStore(OUTBOX, { keyPath: 'seq', autoIncrement: true });
          outbox.createIndex('queue', 'queue', { unique: false });
        }
      };
      open.onsuccess = () => {
        if (settled) {
          open.result.close();
          return;
        }
        finish(() => {
          this._db = open.result;
          this._watchVersion(this._db);
          resolve(this._db);
        });
      };
      open.onerror = () => {
        finish(() => {
          this._opening = null;
          reject(open.error || _blockedError(this.name));
        });
      };
    });
    this._opening = opening;
    return opening;
  }

  _watchVersion(db) {
    db.onversionchange = () => {
      db.close();
      if (this._db === db) {
        this._db = null;
        this._opening = null;
      }
      this.dispatchEvent(new CustomEvent('versionchange', { detail: { name: this.name } }));
    };
  }
}

function _blockedError(name) {
  const error = new Error(`Close other tabs using this app, then retry. The database upgrade for ${name} is blocked.`);
  error.name = 'BlockedError';
  return error;
}

function _claimRecord(record, owner, expires, now) {
  const claim = record.claim;
  if (claim && claim.expires > now && claim.owner !== owner) return false;
  record.claim = { owner, expires };
  return true;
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
  const record = {
    queue: queueKey,
    itemId: item.id,
    idempotencyKey: item.idempotencyKey || item.id,
    method: item.method,
    path: item.path,
    body: item.body,
    identity: item.identity,
    createdAt: item.createdAt,
  };
  if (item.claim) record.claim = item.claim;
  return record;
}

function _publicItem(record) {
  return {
    id: record.itemId || record.id,
    idempotencyKey: record.idempotencyKey || record.itemId || record.id,
    method: record.method,
    path: record.path,
    body: record.body,
    identity: record.identity,
    createdAt: record.createdAt,
  };
}
