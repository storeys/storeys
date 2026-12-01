// Data client that reads through a transport and keeps a copy in `store`.
// While offline, or when the transport fails before any HTTP status, reads
// come from that copy and writes are appended to `queue` and replayed on the
// next `online` event. HTTP 4xx/5xx are the server's answer and are not queued.
//
// `transport` is a DataClient today. A desktop shell passes another object
// with get/post/request. `applyWrite` updates the cached collection so the
// page can show a queued change before the server has it. The server remains
// the authority when the replay response arrives.

import { Http404 } from '../http.js';
import { WriteQueue } from './queue.js';

export class OfflineData extends EventTarget {
  constructor({
    transport,
    store,
    queue = null,
    connectivity = null,
    applyWrite = applyCachedWrite,
    cachePrefix = 'storeys:cache:',
  } = {}) {
    super();
    if (!transport) throw new TypeError('OfflineData needs a transport');
    if (!store) throw new TypeError('OfflineData needs a store');
    this.transport = transport;
    this.store = store;
    this.queue = queue || new WriteQueue(store);
    this.connectivity = connectivity;
    this.applyWrite = applyWrite;
    this.cachePrefix = cachePrefix;
    this._replaying = null;
  }

  start() {
    this.connectivity?.addEventListener('online', () => {
      this.replay();
    });
    if (this._isOnline()) this.replay();
    return this;
  }

  get(path) {
    return this.request(path, { method: 'GET' });
  }

  post(path, body) {
    return this.request(path, { method: 'POST', body });
  }

  async request(path, { method = 'GET', body = null } = {}) {
    const upper = String(method).toUpperCase();
    if (upper === 'GET' || upper === 'HEAD') return this._read(path);
    return this._write(path, upper, body);
  }

  async replay() {
    if (this._replaying) return this._replaying;
    this._replaying = this.queue.replay((item) => this.transport.request(item.path, {
      method: item.method,
      body: item.body,
    })).finally(() => {
      this._replaying = null;
    });
    return this._replaying;
  }

  async _read(path) {
    if (this._isOnline()) {
      try {
        const body = await this.transport.get(path);
        await this._remember(path, body);
        return body;
      } catch (err) {
        if (!_isNetworkFailure(err)) throw err;
      }
    }
    const cached = await this._recall(path);
    if (!cached.hit) throw new Http404(path);
    return cached.body;
  }

  async _write(path, method, body) {
    if (!this._isOnline()) return this._enqueue(path, method, body);
    try {
      const result = await this.transport.request(path, { method, body });
      await this._patchCaches(path, method, body);
      return result;
    } catch (err) {
      if (!_isNetworkFailure(err)) throw err;
      return this._enqueue(path, method, body);
    }
  }

  async _enqueue(path, method, body) {
    const item = await this.queue.enqueue({ method, path, body });
    await this._patchCaches(path, method, body);
    this.dispatchEvent(new Event('queued'));
    return { queued: true, id: item.id };
  }

  async _remember(path, body) {
    await this.store.set(this.cachePrefix + path, { body });
  }

  async _recall(path) {
    const row = await this.store.get(this.cachePrefix + path);
    if (!row || typeof row !== 'object' || !('body' in row)) return { hit: false, body: null };
    return { hit: true, body: row.body };
  }

  async _patchCaches(path, method, body) {
    const keys = await this.store.keys(this.cachePrefix);
    for (const key of keys) {
      const row = await this.store.get(key);
      if (!row || typeof row !== 'object' || !('body' in row)) continue;
      const next = this.applyWrite(row.body, { path, method, body });
      if (next !== row.body) await this.store.set(key, { body: next });
    }
  }

  _isOnline() {
    if (!this.connectivity) return true;
    return this.connectivity.online;
  }
}

export function applyCachedWrite(cached, { path, body }) {
  if (!Array.isArray(cached) || body == null || typeof body !== 'object' || Array.isArray(body)) return cached;
  const id = _idFromPath(path);
  if (id == null || !cached.some((row) => row && row.id === id)) return cached;
  return cached.map((row) => (row && row.id === id ? { ...row, ...body } : row));
}

function _idFromPath(path) {
  const match = String(path).match(/\/(\d+)\/?$/);
  return match ? Number(match[1]) : null;
}

function _isNetworkFailure(err) {
  return err instanceof TypeError;
}
