// Ordered outbox. `store` is any object with get/set (MemoryStore, IndexedDbStore,
// or a desktop file store). Replay sends each entry, then drops it. A failure
// leaves that entry and everything after it for the next reconnect.

export class WriteQueue {
  constructor(store, { key = 'storeys:outbox' } = {}) {
    if (!store) throw new TypeError('WriteQueue needs a store');
    this.store = store;
    this.key = key;
  }

  async enqueue({ method = 'POST', path, body = null, identity = null } = {}) {
    if (!path) throw new TypeError('WriteQueue.enqueue needs a path');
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
  }

  async list() {
    const items = await this.store.get(this.key);
    return Array.isArray(items) ? items : [];
  }

  async remove(id) {
    const items = (await this.list()).filter((item) => item.id !== id);
    await this.store.set(this.key, items);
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
