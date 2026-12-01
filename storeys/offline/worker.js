// Service worker for the app shell, templates, and precompiled bundles.
// Imported by the script you register (example/sw.js). Do not import this
// from a page: the listeners bind to the service worker global.
//
// GET requests for .html, .js, .mjs, and .css are cache-first, then network.
// Everything else, including API calls, is left to the page so OfflineData
// can queue writes and serve IndexedDB.

const CACHE = 'storeys-shell-v1';
let activeIdentity = '';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'precache') {
    if (!data.identity) {
      event.source?.postMessage({ type: 'precache-done', error: 'missing identity' });
      return;
    }
    activeIdentity = String(data.identity);
    const urls = Array.isArray(data.urls) ? data.urls : [];
    event.waitUntil(_precache(urls, activeIdentity, event.source));
    return;
  }
  if (data.type === 'identity') {
    activeIdentity = data.identity ? String(data.identity) : '';
    event.source?.postMessage({ type: 'identity-done', identity: activeIdentity });
    return;
  }
  if (data.type === 'clear') {
    const identity = String(data.identity || '');
    event.waitUntil(_clear(identity, event.source));
  }
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (!_isShell(url.pathname)) return;
  event.respondWith(_cacheFirst(event.request));
});

async function _precache(urls, identity, source) {
  const cache = await caches.open(_cacheName(identity));
  if (urls.length) await cache.addAll(urls);
  source?.postMessage({ type: 'precache-done', count: urls.length, identity });
}

async function _clear(identity, source) {
  if (identity) await caches.delete(_cacheName(identity));
  if (activeIdentity === identity) activeIdentity = '';
  source?.postMessage({ type: 'clear-done', identity });
}

async function _cacheFirst(request) {
  if (!activeIdentity) return fetch(request);
  const cache = await caches.open(_cacheName(activeIdentity));
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

function _cacheName(identity) {
  return `${CACHE}:${identity}`;
}

function _isShell(pathname) {
  return pathname.endsWith('.html')
    || pathname.endsWith('.js')
    || pathname.endsWith('.mjs')
    || pathname.endsWith('.css');
}
