// Ordered outbox. `store` is any object with get/set (MemoryStore, IndexedDbStore,
// or a desktop file store). Replay sends each entry, then drops it. A failure
// leaves that entry and everything after it for the next reconnect.
//
// IndexedDbStore performs each mutation in one database transaction, so two
// tabs (two store objects, one database name) cannot drop an append. Any other
// store is serialized on a chain keyed by that object and queue key. That
// chain covers one object in one realm. A desktop store shared by processes
// implements enqueueItem, listItems, removeItem, and clearItems itself.

export class WriteQueue {
  constructor(store, { key = 'storeys:outbox' } = {}) {
    if (!store) throw new TypeError('WriteQueue needs a store');
    this.store = store;
    this.key = key;
  }

  enqueue({ method = 'POST', path, body = null, identity = null } = {}) {
    if (!path) throw new TypeError('WriteQueue.enqueue needs a path');
    const item = {
      id: crypto.randomUUID(),
      method: String(method).toUpperCase(),
      path,
      body,
      identity,
      createdAt: Date.now(),
    };
    if (_isAtomic(this.store)) return this.store.enqueueItem(this.key, item);
    return _exclusive(this.store, this.key, async () => {
      const items = await this._array();
      items.push(item);
      await this.store.set(this.key, items);
      return item;
    });
  }

  async list() {
    if (_isAtomic(this.store)) return this.store.listItems(this.key);
    return this._array();
  }

  remove(id) {
    if (_isAtomic(this.store)) return this.store.removeItem(this.key, id);
    return _exclusive(this.store, this.key, async () => {
      const items = (await this._array()).filter((item) => item.id !== id);
      await this.store.set(this.key, items);
    });
  }

  clear() {
    if (_isAtomic(this.store)) return this.store.clearItems(this.key);
    return _exclusive(this.store, this.key, () => this.store.delete(this.key));
  }

  async replay(send) {
    const pending = await this.list();
    const sent = [];
    for (const item of pending) {
      await send(item);
      await this.remove(item.id);
      sent.push(item);
    }
    return sent;
  }

  async _array() {
    const items = await this.store.get(this.key);
    return Array.isArray(items) ? items : [];
  }
}

function _isAtomic(store) {
  return typeof store.enqueueItem === 'function'
    && typeof store.listItems === 'function'
    && typeof store.removeItem === 'function'
    && typeof store.clearItems === 'function';
}

const _chains = new WeakMap();

function _exclusive(store, key, run) {
  let byKey = _chains.get(store);
  if (!byKey) {
    byKey = new Map();
    _chains.set(store, byKey);
  }
  const previous = byKey.get(key) || Promise.resolve();
  const current = previous.then(run, run);
  byKey.set(key, current.then(() => {}, () => {}));
  return current;
}
