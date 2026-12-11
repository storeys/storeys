// Ordered outbox. `store` is any object with get/set (MemoryStore, IndexedDbStore,
// or a desktop file store). Replay sends each entry, then drops it. A failure
// leaves that entry and everything after it for the next reconnect.
//
// IndexedDbStore performs each mutation in one database transaction, so two
// tabs (two store objects, one database name) cannot drop an append. Replay
// claims an item in that same transaction (owner and expiry) so a second tab
// skips it until the claim expires. Any other store is serialized on a chain
// keyed by that object and queue key. That chain covers one object in one
// realm. A desktop store shared by processes implements enqueueItem,
// listItems, removeItem, clearItems, claimItem, and releaseClaim itself.

export class WriteQueue {
  constructor(store, { key = 'storeys:outbox' } = {}) {
    if (!store) throw new TypeError('WriteQueue needs a store');
    this.store = store;
    this.key = key;
  }

  enqueue({ method = 'POST', path, body = null, identity = null } = {}) {
    if (!path) throw new TypeError('WriteQueue.enqueue needs a path');
    const id = crypto.randomUUID();
    const item = {
      id,
      idempotencyKey: id,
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
    const items = _isAtomic(this.store) ? await this.store.listItems(this.key) : await this._array();
    return items.map((item) => {
      if (!item?.claim) return item;
      const copy = { ...item };
      delete copy.claim;
      return copy;
    });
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

  claim(id, { owner, ttl = 30000, now = Date.now() } = {}) {
    const expires = now + ttl;
    if (typeof this.store.claimItem === 'function') {
      return this.store.claimItem(this.key, id, { owner, expires, now });
    }
    return _exclusive(this.store, this.key, async () => {
      const items = await this._array();
      const found = items.find((item) => item.id === id);
      if (!found) return { state: 'missing', item: null };
      if (!_holdClaim(found, owner, expires, now)) return { state: 'held', item: null };
      await this.store.set(this.key, items);
      return { state: 'ok', item: _withoutClaim(found) };
    });
  }

  release(id, owner) {
    if (typeof this.store.releaseClaim === 'function') return this.store.releaseClaim(this.key, id, owner);
    return _exclusive(this.store, this.key, async () => {
      const items = await this._array();
      let changed = false;
      for (const item of items) {
        if (item.id === id && item.claim?.owner === owner) {
          delete item.claim;
          changed = true;
        }
      }
      if (changed) await this.store.set(this.key, items);
    });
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

function _holdClaim(item, owner, expires, now) {
  if (item.claim && item.claim.expires > now && item.claim.owner !== owner) return false;
  item.claim = { owner, expires };
  return true;
}

function _withoutClaim(item) {
  const copy = { ...item };
  delete copy.claim;
  return copy;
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
