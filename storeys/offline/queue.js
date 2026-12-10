// Ordered outbox. `store` is any object with get/set (MemoryStore, IndexedDbStore,
// or a desktop file store). Replay sends each entry, then drops it. A failure
// leaves that entry and everything after it for the next reconnect.
//
// Every read-modify-write and every delete of this key runs on one chain per
// store and key, shared by every WriteQueue that uses them. Two enqueues, or
// an enqueue overlapping remove or clear, cannot drop an item.

export class WriteQueue {
  constructor(store, { key = 'storeys:outbox' } = {}) {
    if (!store) throw new TypeError('WriteQueue needs a store');
    this.store = store;
    this.key = key;
  }

  enqueue({ method = 'POST', path, body = null, identity = null } = {}) {
    if (!path) throw new TypeError('WriteQueue.enqueue needs a path');
    return _exclusive(this.store, this.key, async () => {
      const items = await this.list();
      const item = {
        id: crypto.randomUUID(),
        method: String(method).toUpperCase(),
        path,
        body,
        identity,
        createdAt: Date.now(),
      };
      items.push(item);
      await this.store.set(this.key, items);
      return item;
    });
  }

  async list() {
    const items = await this.store.get(this.key);
    return Array.isArray(items) ? items : [];
  }

  remove(id) {
    return _exclusive(this.store, this.key, async () => {
      const items = (await this.list()).filter((item) => item.id !== id);
      await this.store.set(this.key, items);
    });
  }

  clear() {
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
