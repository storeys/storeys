// Register the service worker and ask it to precache a list of URLs:
// the app shell, templates, and any precompiled template bundles.
// The cache is namespaced by identity, the same key OfflineData uses.
// The worker itself lives at storeys/offline/worker.js. Register a script
// whose URL is under the scope you need (see example/sw.js); a worker cannot
// claim a wider scope than its own directory unless the server sends
// Service-Worker-Allowed.

import { identityKey } from './identity.js';
import { namespaceName } from './shell.js';

export async function registerCache({ script, scope, urls = [], identity, namespace } = {}) {
  const id = identityKey(identity);
  const ns = namespaceName(namespace);
  if (typeof navigator === 'undefined' || !navigator.serviceWorker) return null;
  const controlled = _whenControlled();
  const options = { type: 'module' };
  if (scope) options.scope = scope;
  const scriptUrl = new URL(script, globalThis.location.href);
  if (namespace != null) scriptUrl.searchParams.set('namespace', ns);
  await navigator.serviceWorker.register(scriptUrl.href, options);
  const worker = await controlled;
  const done = await _post(worker, { type: 'precache', urls, identity: id }, 'precache-done');
  if (done.error) throw new TypeError(done.error);
  return navigator.serviceWorker.controller;
}

export async function setShellIdentity(identity) {
  return _sendEncoded('identity', identityKey(identity), 'identity-done');
}

export async function clearShellCache(identity) {
  return _sendEncoded('clear', identityKey(identity), 'clear-done');
}

export function shellForServiceWorker() {
  return {
    clear: (encoded) => _sendEncoded('clear', encoded, 'clear-done'),
    rotate: (encoded) => _sendEncoded('identity', encoded, 'identity-done'),
  };
}

function _whenControlled() {
  if (navigator.serviceWorker.controller) return Promise.resolve(navigator.serviceWorker.controller);
  return new Promise((resolve) => {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      resolve(navigator.serviceWorker.controller);
    }, { once: true });
  });
}

function _sendEncoded(type, encoded, reply) {
  const worker = _controller();
  if (!worker) return Promise.resolve(null);
  return _post(worker, { type, identity: encoded }, reply);
}

function _controller() {
  return typeof navigator !== 'undefined' ? navigator.serviceWorker?.controller : null;
}

function _post(worker, message, type) {
  const done = new Promise((resolve) => {
    const onMessage = (event) => {
      if (event.data?.type !== type) return;
      navigator.serviceWorker.removeEventListener('message', onMessage);
      resolve(event.data);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
  });
  worker.postMessage(message);
  return done;
}
