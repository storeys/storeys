// Shell identity for each controlled client, stored in the Cache API so a
// restarted service worker can serve that client's account cache before the
// page sends another message. One browser profile can have several tabs, so
// the identity is keyed by client id and is never applied to a different
// client. `caches` is the Cache Storage (or a test double with open/delete
// and cache.keys). `fetchImpl` performs the network request when that
// client's cache misses, or when the client has no identity.

export const DEFAULT_NAMESPACE = 'default';
export const SHELL_IDENTITY_URL = 'https://storeys.local/active-identity';
export const CLIENT_IDENTITY_PREFIX = 'https://storeys.local/client/';

// `namespace` is the app on this origin. Every cache name starts with
// `storeys-shell:<namespace>:`. Omitted means `default`. A value that is not
// lowercase letters, digits, and hyphens is rejected.
export function namespaceName(namespace) {
  if (namespace == null) return DEFAULT_NAMESPACE;
  const value = String(namespace);
  if (!/^[a-z0-9-]+$/.test(value)) throw new TypeError('Invalid shell namespace');
  return value;
}

export function shellPrefix(namespace) {
  return `storeys-shell:${namespaceName(namespace)}:`;
}

export function shellCacheName(identity, namespace) {
  return `${shellPrefix(namespace)}v1:${identity}`;
}

export function shellMetaCache(namespace) {
  return `${shellPrefix(namespace)}meta`;
}

export const SHELL_META_CACHE = shellMetaCache();

export async function purgeOldShellCaches(caches, namespace) {
  const prefix = shellPrefix(namespace);
  const current = `${prefix}v1:`;
  const meta = shellMetaCache(namespace);
  if (typeof caches.keys !== 'function') return [];
  const names = await caches.keys();
  const removed = [];
  for (const name of names) {
    const label = typeof name === 'string' ? name : name?.name;
    if (!label || !label.startsWith(prefix)) continue;
    if (label === meta || label.startsWith(current)) continue;
    await caches.delete(label);
    removed.push(label);
  }
  return removed;
}

export function clientIdentityUrl(clientId) {
  return `${CLIENT_IDENTITY_PREFIX}${encodeURIComponent(clientId)}`;
}

// A subresource fetch names the existing client. A navigation often has an
// empty clientId and a resultingClientId for the document that will load.
// replacesClientId is the document being replaced, whose identity should
// follow the navigation until the new page says otherwise.
export function fetchClientId(event) {
  const clientId = String(event?.clientId || '');
  const resultingClientId = String(event?.resultingClientId || '');
  const replacesClientId = String(event?.replacesClientId || '');
  if (clientId) return { id: clientId, replaces: '' };
  return { id: resultingClientId, replaces: replacesClientId };
}

export function createShell({ caches, fetchImpl, namespace } = {}) {
  if (!caches) throw new TypeError('createShell needs caches');
  if (typeof fetchImpl !== 'function') throw new TypeError('createShell needs fetchImpl');
  const ns = namespaceName(namespace);
  const metaCache = shellMetaCache(ns);

  const memory = new Map();
  const generations = new Map();
  let restoring = null;

  function start() {
    if (!restoring) restoring = _restore();
    return restoring;
  }

  function current(clientId) {
    return memory.get(clientId) || '';
  }

  function clients() {
    return [...memory.entries()].map(([id, identity]) => ({ id, identity }));
  }

  function cacheName(clientId) {
    const identity = current(clientId);
    return identity ? shellCacheName(identity, ns) : '';
  }

  async function setIdentity(clientId, identity) {
    const id = _requireClient(clientId);
    const value = _requireIdentity(identity);
    const ticket = _bump(id);
    memory.set(id, value);
    await _writeClient(caches, id, value, metaCache);
    if (ticket !== _generation(id)) await _writeClient(caches, id, memory.get(id) || '', metaCache);
    return memory.get(id) || '';
  }

  async function adopt(clientId, replacesClientId) {
    await start();
    const id = String(clientId || '');
    const previousId = String(replacesClientId || '');
    if (!id || !previousId || id === previousId || memory.has(id)) return current(id);
    const previous = memory.get(previousId);
    if (!previous) return '';
    return setIdentity(id, previous);
  }

  async function clear(clientId, identity) {
    const id = String(clientId || '');
    if (!id) return '';
    const target = _validStored(String(identity || ''));
    const ticket = _bump(id);
    const bound = memory.get(id) || '';
    if (!target || bound === target) {
      memory.delete(id);
      await _writeClient(caches, id, '', metaCache);
    }
    if (ticket !== _generation(id)) await _writeClient(caches, id, memory.get(id) || '', metaCache);
    if (target) await _dropCacheIfUnused(target);
    return memory.get(id) || '';
  }

  async function handleFetch(request, clientId) {
    await start();
    const identity = clientId ? (memory.get(clientId) || '') : '';
    if (!identity) return fetchImpl(request);
    const cache = await caches.open(shellCacheName(identity, ns));
    const hit = await cache.match(request);
    if (hit) return hit;
    const response = await fetchImpl(request);
    if (response?.ok && memory.get(clientId) === identity) await cache.put(request, response.clone());
    return response;
  }

  function _generation(clientId) {
    return generations.get(clientId) || 0;
  }

  function _bump(clientId) {
    const next = _generation(clientId) + 1;
    generations.set(clientId, next);
    return next;
  }

  async function _restore() {
    await purgeOldShellCaches(caches, ns);
    const snapshot = new Map(generations);
    const cache = await caches.open(metaCache);
    await cache.delete(SHELL_IDENTITY_URL);
    const stored = await _readClients(cache);
    for (const [clientId, raw] of stored) {
      if (_generation(clientId) !== (snapshot.get(clientId) || 0)) continue;
      const valid = _validStored(raw);
      if (!valid) {
        memory.delete(clientId);
        if (raw) await _writeClient(caches, clientId, '', metaCache);
        if (_generation(clientId) !== (snapshot.get(clientId) || 0)) {
          await _writeClient(caches, clientId, memory.get(clientId) || '', metaCache);
        }
        continue;
      }
      memory.set(clientId, valid);
    }
  }

  async function _dropCacheIfUnused(identity) {
    for (const value of memory.values()) {
      if (value === identity) return;
    }
    await caches.delete(shellCacheName(identity, ns));
  }

  return { start, current, clients, cacheName, setIdentity, adopt, clear, handleFetch };
}

async function _readClients(cache) {
  if (typeof cache.keys !== 'function') return [];
  const keys = await cache.keys();
  const entries = [];
  for (const key of keys) {
    const url = typeof key === 'string' ? key : key.url;
    if (!url || !url.startsWith(CLIENT_IDENTITY_PREFIX)) continue;
    const hit = await cache.match(url);
    if (!hit) continue;
    const clientId = decodeURIComponent(url.slice(CLIENT_IDENTITY_PREFIX.length));
    entries.push([clientId, await hit.text()]);
  }
  return entries;
}

async function _writeClient(caches, clientId, value, metaCache = SHELL_META_CACHE) {
  const cache = await caches.open(metaCache);
  const url = clientIdentityUrl(clientId);
  if (!value) {
    await cache.delete(url);
    return;
  }
  await cache.put(url, new Response(value));
}

function _requireClient(clientId) {
  const value = String(clientId || '');
  if (!value) throw new TypeError('A client id is required');
  return value;
}

function _requireIdentity(identity) {
  const value = _validStored(String(identity || ''));
  if (!value) throw new TypeError('Invalid shell identity');
  return value;
}

function _validStored(value) {
  if (typeof value !== 'string' || value === '') return '';
  if (!/^(?:[A-Za-z0-9\-_.~]|%[0-9A-Fa-f]{2})+$/.test(value)) return '';
  return value;
}
