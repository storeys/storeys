// Service worker for the app shell, templates, and precompiled bundles.
// Imported by the script you register (example/sw.js). Do not import this
// from a page: the listeners bind to the service worker global.
//
// GET requests for .html, .js, .mjs, and .css are cache-first, then network.
// Everything else, including API calls, is left to the page so OfflineData
// can queue writes and serve IndexedDB.

const CACHE = 'storeys-shell-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'precache') return;
  const urls = Array.isArray(event.data.urls) ? event.data.urls : [];
  event.waitUntil(_precache(urls, event.source));
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (!_isShell(url.pathname)) return;
  event.respondWith(_cacheFirst(event.request));
});

async function _precache(urls, source) {
  const cache = await caches.open(CACHE);
  await cache.addAll(urls);
  source?.postMessage({ type: 'precache-done', count: urls.length });
}

async function _cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

function _isShell(pathname) {
  return pathname.endsWith('.html')
    || pathname.endsWith('.js')
    || pathname.endsWith('.mjs')
    || pathname.endsWith('.css');
}
