import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { registerCache } from '../storeys/offline/register.js';

const previousNavigator = globalThis.navigator;
const previousLocation = globalThis.location;

after(() => {
  delete globalThis.navigator.serviceWorker;
  if (previousLocation === undefined) delete globalThis.location;
  else globalThis.location = previousLocation;
  void previousNavigator;
});

function installNavigator(initial) {
  const change = new Set();
  const messages = new Set();
  let controller = initial || null;
  const posted = [];
  const serviceWorker = {
    get controller() { return controller; },
    addEventListener(type, fn) {
      if (type === 'controllerchange') change.add(fn);
      if (type === 'message') messages.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'controllerchange') change.delete(fn);
      if (type === 'message') messages.delete(fn);
    },
    async register(url) {
      return { scriptURL: url };
    },
  };
  Object.defineProperty(globalThis.navigator, 'serviceWorker', {
    configurable: true,
    writable: true,
    value: serviceWorker,
  });
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    writable: true,
    value: { href: 'http://app.test/example/offline.html' },
  });
  return {
    posted,
    control(scriptURL, ack = {}) {
      controller = {
        scriptURL,
        postMessage(message) {
          posted.push({ scriptURL, message });
          const event = {
            data: {
              type: 'precache-done',
              count: ack.count ?? message.urls?.length ?? 0,
              identity: message.identity,
              namespace: ack.namespace ?? (new URL(scriptURL).searchParams.get('namespace') || 'default'),
              scriptURL: ack.scriptURL ?? scriptURL,
              error: ack.error,
            },
          };
          for (const fn of messages) fn(event);
        },
      };
      for (const fn of change) fn();
    },
  };
}

test('the first install precaches only after the new worker controls the page', async () => {
  const fake = installNavigator();
  const pending = registerCache({
    script: '/example/sw.js',
    identity: 'ada',
    urls: ['/example/app.js'],
    timeout: 300,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(fake.posted.length, 0);
  fake.control('http://app.test/example/sw.js');
  await pending;
  assert.equal(fake.posted.length, 1);
  assert.equal(fake.posted[0].message.urls[0], '/example/app.js');
});

test('an upgrade does not precache the old controller', async () => {
  const fake = installNavigator({
    scriptURL: 'http://app.test/example/old-sw.js',
    postMessage() { throw new Error('posted to the old worker'); },
  });
  const pending = registerCache({
    script: '/example/sw.js',
    identity: 'ada',
    urls: ['/example/app.js'],
    timeout: 300,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(fake.posted.length, 0);
  fake.control('http://app.test/example/sw.js');
  await pending;
  assert.equal(fake.posted[0].scriptURL, 'http://app.test/example/sw.js');
});

test('a namespace change waits for the namespaced worker', async () => {
  const fake = installNavigator({
    scriptURL: 'http://app.test/example/sw.js',
    postMessage() { throw new Error('posted to the previous namespace'); },
  });
  const pending = registerCache({
    script: '/example/sw.js',
    identity: 'ada',
    namespace: 'abapanda',
    urls: ['/example/app.js'],
    timeout: 300,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  fake.control('http://app.test/example/sw.js?namespace=abapanda');
  await pending;
  assert.equal(new URL(fake.posted[0].scriptURL).searchParams.get('namespace'), 'abapanda');
  assert.equal(fake.posted[0].message.namespace, 'abapanda');
});

test('an identical re-register precaches the current controller', async () => {
  const scriptURL = 'http://app.test/example/sw.js';
  const fake = installNavigator();
  fake.control(scriptURL);
  await registerCache({ script: '/example/sw.js', identity: 'ada', urls: ['/example/app.js'], timeout: 300 });
  assert.equal(fake.posted.length, 1);
  assert.equal(fake.posted[0].scriptURL, scriptURL);
});

test('registerCache times out when the new worker never takes control', async () => {
  installNavigator({
    scriptURL: 'http://app.test/example/old-sw.js',
    postMessage() { throw new Error('posted to the old worker'); },
  });
  await assert.rejects(
    registerCache({ script: '/example/sw.js', identity: 'ada', urls: ['/x.js'], timeout: 40 }),
    /did not control the page in time/,
  );
});
