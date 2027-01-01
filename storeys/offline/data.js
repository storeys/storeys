// Data client that reads through a transport and keeps a copy in `store`.
// The copy and the write queue are namespaced by `identity`, so two accounts
// on one browser profile do not share cached API data or replay each other's
// writes. Call clear() on logout and rotate() when the account changes.
//
// While offline, or when the transport fails before any HTTP status, reads
// come from that copy and writes are appended to the queue and replayed on
// the next `online` event. HTTP 4xx/5xx are the server's answer and are not
// queued. Replay takes navigator.locks when the browser has it, and otherwise
// a claim (owner and expiry) written in the same transaction as the read, so
// two tabs do not send one item. A crashed tab's claim expires. Each attempt
// sends the item's stable Idempotency-Key; the server must treat that key as
// the same write. `shell` is optional: the service worker cache, or a desktop
// cache, with clear(identity) and rotate(identity).

import { isNetworkFailure, isRequestError } from '../data/client.js';
import { Http404 } from '../http.js';
import { identityKey } from './identity.js';
import { WriteQueue } from './queue.js';

export class OfflineData extends EventTarget {
  constructor({
    transport,
    store,
    identity,
    connectivity = null,
    applyWrite = applyCachedWrite,
    shell = null,
    leaseMs = 30000,
    locks,
    now = () => Date.now(),
  } = {}) {
    super();
    if (!transport) throw new TypeError('OfflineData needs a transport');
    if (!store) throw new TypeError('OfflineData needs a store');
    this.transport = transport;
    this.store = store;
    this.connectivity = connectivity;
    this.applyWrite = applyWrite;
    this.shell = shell;
    this.identity = identityKey(identity);
    this.queue = new WriteQueue(store, { key: this._queueKey() });
    this.leaseMs = leaseMs;
    this.locks = locks;
    this.now = now;
    this._owner = crypto.randomUUID();
    this._generation = 0;
    this._abort = null;
  }

  start() {
    this.connectivity?.addEventListener('online', () => {
      this._kick();
    });
    if (this._isOnline()) this._kick();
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
    this._generation += 1;
    this._abort?.abort();
    const generation = this._generation;
    const controller = new AbortController();
    this._abort = controller;
    const run = () => this._replay(generation, controller.signal);
    try {
      return await this._withReplayLock(run);
    } finally {
      if (this._abort === controller) this._abort = null;
    }
  }

  async clear() {
    this._cancelReplay();
    const keys = await this.store.keys(this._cachePrefix());
    for (const key of keys) await this.store.delete(key);
    await this.queue.clear();
    await this.shell?.clear?.(this.identity);
    this.dispatchEvent(new Event('cleared'));
  }

  async rotate(identity) {
    const next = identityKey(identity);
    if (next === this.identity) return this;
    this._cancelReplay();
    this.identity = next;
    this.queue = new WriteQueue(this.store, { key: this._queueKey() });
    await this.shell?.rotate?.(this.identity);
    if (this._isOnline()) await this.replay();
    this.dispatchEvent(new Event('rotated'));
    return this;
  }

  _withReplayLock(run) {
    const locks = this.locks === undefined ? globalThis.navigator?.locks : this.locks;
    if (!locks?.request) return run();
    return locks.request(`storeys:replay:${this._queueKey()}`, run);
  }

  _cancelReplay() {
    this._generation += 1;
    this._abort?.abort();
  }

  _kick() {
    this.replay().catch((err) => {
      if (err?.name === 'AbortError') return;
      throw err;
    });
  }

  async _replay(generation, signal) {
    const sent = [];
    const seen = new Set();
    while (generation === this._generation && !signal.aborted) {
      const pending = await this.queue.list();
      const batch = pending.filter((item) => !seen.has(item.id));
      if (!batch.length) break;
      for (const item of batch) {
        seen.add(item.id);
        if (signal.aborted || generation !== this._generation) throw _abortError();
        if (item.identity && item.identity !== this.identity) continue;
        const claimed = await this.queue.claim(item.id, {
          owner: this._owner,
          ttl: this.leaseMs,
          now: this.now(),
        });
        if (!claimed || claimed.state === 'missing') continue;
        if (claimed.state === 'held') return sent;
        const live = claimed.item;
        if (live.identity && live.identity !== this.identity) {
          await this.queue.release(item.id, this._owner);
          continue;
        }
        try {
          await this.transport.request(live.path, {
            method: live.method,
            body: live.body,
            signal,
            headers: { 'Idempotency-Key': live.idempotencyKey || live.id },
          });
        } catch (err) {
          if (_isAbort(err) || signal.aborted || generation !== this._generation) {
            await this.queue.release(item.id, this._owner);
            throw _abortError();
          }
          if (isNetworkFailure(err)) {
            await this.queue.release(item.id, this._owner);
            throw err;
          }
          if (_isConstruction(err)) {
            await this.queue.release(item.id, this._owner);
            continue;
          }
          await this.queue.release(item.id, this._owner);
          throw err;
        }
        if (signal.aborted || generation !== this._generation) throw _abortError();
        const after = await this.queue.list();
        const row = after.find((entry) => entry.id === item.id);
        if (!row || (row.identity && row.identity !== this.identity)) continue;
        await this.queue.remove(item.id);
        sent.push(row);
      }
    }
    if (signal.aborted || generation !== this._generation) throw _abortError();
    return sent;
  }

  async _read(path) {
    if (this._isOnline()) {
      try {
        const body = await this.transport.get(path);
        await this._remember(path, body);
        return body;
      } catch (err) {
        if (!isNetworkFailure(err)) throw err;
      }
    }
    const cached = await this._recall(path);
    if (!cached.hit) throw new Http404(path);
    return cached.body;
  }

  async _write(path, method, body) {
    this._prepare(path, method, body);
    if (!this._isOnline()) return this._enqueue(path, method, body);
    try {
      const result = await this.transport.request(path, { method, body });
      await this._patchCaches(path, method, body);
      return result;
    } catch (err) {
      if (!isNetworkFailure(err)) throw err;
      return this._enqueue(path, method, body);
    }
  }

  async _enqueue(path, method, body) {
    const item = await this.queue.enqueue({ method, path, body, identity: this.identity });
    await this._patchCaches(path, method, body);
    this.dispatchEvent(new Event('queued'));
    return { queued: true, id: item.id };
  }

  async _remember(path, body) {
    await this.store.set(this._cachePrefix() + path, { body });
  }

  async _recall(path) {
    const row = await this.store.get(this._cachePrefix() + path);
    if (!row || typeof row !== 'object' || !('body' in row)) return { hit: false, body: null };
    return { hit: true, body: row.body };
  }

  async _patchCaches(path, method, body) {
    const keys = await this.store.keys(this._cachePrefix());
    for (const key of keys) {
      const row = await this.store.get(key);
      if (!row || typeof row !== 'object' || !('body' in row)) continue;
      const next = this.applyWrite(row.body, { path, method, body });
      if (next !== row.body) await this.store.set(key, { body: next });
    }
  }

  _cachePrefix() {
    return `storeys:cache:${this.identity}:`;
  }

  _queueKey() {
    return `storeys:outbox:${this.identity}`;
  }

  _prepare(path, method, body) {
    if (typeof this.transport.build !== 'function') return;
    this.transport.build(path, { method, body });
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

function _isConstruction(err) {
  return isRequestError(err) || (err instanceof TypeError && !isNetworkFailure(err));
}

function _isAbort(err) {
  return err?.name === 'AbortError' || err?.name === 'TimeoutError';
}

function _abortError() {
  const err = new Error('The replay was aborted');
  err.name = 'AbortError';
  return err;
}
