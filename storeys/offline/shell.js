// Active shell identity, stored in the Cache API so a restarted service worker
// can serve the right account's cache before the page sends another message.
// `caches` is the Cache Storage (or a test double with the same open/delete).
// `fetchImpl` performs the network request when the identity cache misses.

export const SHELL_META_CACHE = 'storeys-shell-meta';
export const SHELL_IDENTITY_URL = 'https://storeys.local/active-identity';

export function shellCacheName(identity) {
  return `storeys-shell-v1:${identity}`;
}

export function createShell({ caches, fetchImpl }) {
  if (!caches) throw new TypeError('createShell needs caches');
  if (typeof fetchImpl !== 'function') throw new TypeError('createShell needs fetchImpl');

  let memory = '';
  let generation = 0;
  let restoring = null;

  function start() {
    if (!restoring) restoring = _restore();
    return restoring;
  }

  function current() {
    return memory;
  }

  function cacheName() {
    return memory ? shellCacheName(memory) : '';
  }

  async function setIdentity(identity) {
    const value = _requireIdentity(identity);
    generation += 1;
    const ticket = generation;
    memory = value;
    await _writeStored(caches, value);
    if (ticket !== generation) await _writeStored(caches, memory);
    return memory;
  }

  async function clear(identity) {
    const target = String(identity || '');
    generation += 1;
    const ticket = generation;
    if (target) await caches.delete(shellCacheName(target));
    if (!target || memory === target) {
      memory = '';
      await _writeStored(caches, '');
    }
    if (ticket !== generation) await _writeStored(caches, memory);
    return memory;
  }

  async function handleFetch(request) {
    await start();
    const identity = memory;
    if (!identity) return fetchImpl(request);
    const cache = await caches.open(shellCacheName(identity));
    const hit = await cache.match(request);
    if (hit) return hit;
    const response = await fetchImpl(request);
    if (response?.ok && memory === identity) await cache.put(request, response.clone());
    return response;
  }

  async function _restore() {
    const ticket = generation;
    const raw = await _readStored(caches);
    if (ticket !== generation) return memory;
    if (raw == null) {
      memory = '';
      return memory;
    }
    const stored = _validStored(raw);
    memory = stored;
    if (stored !== raw) await _writeStored(caches, '');
    if (ticket !== generation) await _writeStored(caches, memory);
    return memory;
  }

  return { start, current, cacheName, setIdentity, clear, handleFetch };
}

async function _readStored(caches) {
  const cache = await caches.open(SHELL_META_CACHE);
  const hit = await cache.match(SHELL_IDENTITY_URL);
  if (!hit) return null;
  return hit.text();
}

async function _writeStored(caches, value) {
  const cache = await caches.open(SHELL_META_CACHE);
  if (!value) {
    await cache.delete(SHELL_IDENTITY_URL);
    return;
  }
  await cache.put(SHELL_IDENTITY_URL, new Response(value));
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
