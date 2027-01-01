// Register the service worker and ask it to precache a list of URLs:
// the app shell, templates, and any precompiled template bundles.
// The cache is namespaced by identity, the same key OfflineData uses.
// The worker itself lives at storeys/offline/worker.js. Register a script
// whose URL is under the scope you need (see example/sw.js); a worker cannot
// claim a wider scope than its own directory unless the server sends
// Service-Worker-Allowed.

import { identityKey } from './identity.js';
import { namespaceName } from './shell.js';

export async function registerCache({
  script,
  scope,
  urls = [],
  identity,
  namespace,
  timeout = 10000,
} = {}) {
  const id = identityKey(identity);
  const ns = namespaceName(namespace);
  if (typeof navigator === 'undefined' || !navigator.serviceWorker) return null;
  const options = { type: 'module' };
  if (scope) options.scope = scope;
  const scriptUrl = new URL(script, globalThis.location?.href || 'http://localhost/');
  if (namespace != null) scriptUrl.searchParams.set('namespace', ns);
  await navigator.serviceWorker.register(scriptUrl.href, options);
  const worker = await _waitForController(scriptUrl.href, timeout);
  const done = await _post(worker, { type: 'precache', urls, identity: id, namespace: ns }, 'precache-done');
  if (done.error) throw new TypeError(done.error);
  if (!_sameWorker(done.scriptURL, scriptUrl.href) || done.namespace !== ns) {
    throw new Error('Precache was acknowledged by a different service worker.');
  }
  if (urls.length && !(done.count >= urls.length)) {
    throw new Error('The service worker did not precache the requested URLs.');
  }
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

function _waitForController(scriptUrl, timeout) {
  const ready = () => {
    const controller = navigator.serviceWorker.controller;
    return _sameWorker(controller?.scriptURL, scriptUrl) ? controller : null;
  };
  const current = ready();
  if (current) return Promise.resolve(current);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      navigator.serviceWorker.removeEventListener('controllerchange', onChange);
      reject(new Error(`The service worker at ${scriptUrl} did not control the page in time.`));
    }, timeout);
    const onChange = () => {
      const controller = ready();
      if (!controller) return;
      clearTimeout(timer);
      navigator.serviceWorker.removeEventListener('controllerchange', onChange);
      resolve(controller);
    };
    navigator.serviceWorker.addEventListener('controllerchange', onChange);
  });
}

function _sameWorker(actual, expected) {
  if (!actual) return false;
  let left;
  let right;
  try {
    left = new URL(actual);
    right = new URL(expected);
  } catch {
    return false;
  }
  return left.origin === right.origin
    && left.pathname === right.pathname
    && left.searchParams.get('namespace') === right.searchParams.get('namespace');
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
