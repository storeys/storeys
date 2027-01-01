// Service worker for the app shell, templates, and precompiled bundles.
// Imported by the script you register (example/sw.js). Do not import this
// from a page: the listeners bind to the service worker global.
//
// Each controlled client has its own identity, stored in the Cache API and
// restored before a fetch is answered, including after the browser kills and
// restarts this worker. A fetch is answered from that client's cache only.
// GET requests for .html, .js, .mjs, and .css are cache-first, then network.
// API calls are left to the page.

import { createShell, fetchClientId, namespaceName } from './shell.js';

const namespace = namespaceName(new URL(self.location.href).searchParams.get('namespace'));

const shell = createShell({
  caches: self.caches,
  fetchImpl: (request) => fetch(request),
  namespace,
});

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([self.clients.claim(), shell.start()]));
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'precache') {
    event.waitUntil(_precache(data, event.source));
    return;
  }
  if (data.type === 'identity') {
    event.waitUntil(_identify(data.identity, event.source));
    return;
  }
  if (data.type === 'clear') {
    event.waitUntil(_clear(data.identity, event.source));
  }
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (!_isShell(url.pathname)) return;
  event.respondWith(_respond(event));
});

async function _respond(event) {
  const { id, replaces } = fetchClientId(event);
  if (replaces && id) await shell.adopt(id, replaces);
  return shell.handleFetch(event.request, id);
}

async function _precache(data, source) {
  if (!data.identity || !source?.id) {
    source?.postMessage({ type: 'precache-done', error: 'missing identity' });
    return;
  }
  await shell.setIdentity(source.id, data.identity);
  const urls = Array.isArray(data.urls) ? data.urls : [];
  const cache = await self.caches.open(shell.cacheName(source.id));
  if (urls.length) await cache.addAll(urls);
  source.postMessage({
    type: 'precache-done',
    count: urls.length,
    identity: shell.current(source.id),
    namespace,
    scriptURL: self.location.href,
  });
}

async function _identify(identity, source) {
  if (!source?.id) {
    source?.postMessage({ type: 'identity-done', error: 'missing client' });
    return;
  }
  try {
    const current = await shell.setIdentity(source.id, identity);
    source.postMessage({ type: 'identity-done', identity: current });
  } catch (err) {
    source.postMessage({ type: 'identity-done', error: err.message });
  }
}

async function _clear(identity, source) {
  if (!source?.id) {
    source?.postMessage({ type: 'clear-done', error: 'missing client' });
    return;
  }
  const current = await shell.clear(source.id, String(identity || ''));
  source.postMessage({ type: 'clear-done', identity: current });
}

function _isShell(pathname) {
  return pathname.endsWith('.html')
    || pathname.endsWith('.js')
    || pathname.endsWith('.mjs')
    || pathname.endsWith('.css');
}
