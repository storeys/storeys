// Register the service worker and ask it to precache a list of URLs:
// the app shell, templates, and any precompiled template bundles.
// The worker itself lives at storeys/offline/worker.js. Register a script
// whose URL is under the scope you need (see example/sw.js); a worker cannot
// claim a wider scope than its own directory unless the server sends
// Service-Worker-Allowed.

export async function registerCache({ script, scope, urls = [] } = {}) {
  if (typeof navigator === 'undefined' || !navigator.serviceWorker) return null;
  const controlled = _whenControlled();
  const options = { type: 'module' };
  if (scope) options.scope = scope;
  await navigator.serviceWorker.register(script, options);
  const worker = await controlled;
  const done = _message('precache-done');
  worker.postMessage({ type: 'precache', urls });
  await done;
  return navigator.serviceWorker.controller;
}

function _whenControlled() {
  if (navigator.serviceWorker.controller) return Promise.resolve(navigator.serviceWorker.controller);
  return new Promise((resolve) => {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      resolve(navigator.serviceWorker.controller);
    }, { once: true });
  });
}

function _message(type) {
  return new Promise((resolve) => {
    const onMessage = (event) => {
      if (event.data?.type !== type) return;
      navigator.serviceWorker.removeEventListener('message', onMessage);
      resolve(event.data);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
  });
}
