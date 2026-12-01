import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createShell,
  SHELL_IDENTITY_URL,
  SHELL_META_CACHE,
  shellCacheName,
} from '../storeys/offline/shell.js';

const PAGE = 'https://app.test/example/offline.html';

function createMemoryCaches() {
  const buckets = new Map();
  return {
    async open(name) {
      if (!buckets.has(name)) buckets.set(name, new Map());
      const bucket = buckets.get(name);
      return {
        async match(request) {
          const url = urlOf(request);
          if (!bucket.has(url)) return undefined;
          return new Response(bucket.get(url));
        },
        async put(request, response) {
          bucket.set(urlOf(request), await response.clone().text());
        },
        async delete(request) {
          return bucket.delete(urlOf(request));
        },
      };
    },
    async delete(name) {
      return buckets.delete(name);
    },
    async keys() {
      return [...buckets.keys()];
    },
    bucket(name) {
      return buckets.get(name);
    },
  };
}

function urlOf(request) {
  return typeof request === 'string' ? request : request.url;
}

async function seed(caches, identity, body) {
  const cache = await caches.open(shellCacheName(identity));
  await cache.put(PAGE, new Response(body));
}

test('a restarted worker serves the identity cache while offline', async () => {
  const caches = createMemoryCaches();
  const first = createShell({ caches, fetchImpl: async () => new Response('online', { status: 200 }) });
  await first.setIdentity('ada');
  await seed(caches, 'ada', 'ada-shell');
  const restarted = createShell({
    caches,
    fetchImpl: async () => { throw new Error('offline'); },
  });
  await restarted.start();
  assert.equal(restarted.current(), 'ada');
  const response = await restarted.handleFetch(PAGE);
  assert.equal(await response.text(), 'ada-shell');
});

test('a restarted worker follows rotate() and does not serve the previous account', async () => {
  const caches = createMemoryCaches();
  const first = createShell({ caches, fetchImpl: async () => new Response('online', { status: 200 }) });
  await first.setIdentity('ada');
  await seed(caches, 'ada', 'ada-shell');
  await first.setIdentity('grace');
  await seed(caches, 'grace', 'grace-shell');
  const restarted = createShell({
    caches,
    fetchImpl: async () => new Response('network', { status: 200 }),
  });
  await restarted.start();
  assert.equal(restarted.current(), 'grace');
  assert.equal(await (await restarted.handleFetch(PAGE)).text(), 'grace-shell');
});

test('restart after clear() or logout does not serve the old identity', async () => {
  const caches = createMemoryCaches();
  const first = createShell({ caches, fetchImpl: async () => new Response('online', { status: 200 }) });
  await first.setIdentity('ada');
  await seed(caches, 'ada', 'secret');
  await first.clear('ada');
  const restarted = createShell({
    caches,
    fetchImpl: async () => new Response('logged-out', { status: 200 }),
  });
  await restarted.start();
  assert.equal(restarted.current(), '');
  assert.equal(await (await restarted.handleFetch(PAGE)).text(), 'logged-out');
  assert.equal(caches.bucket(shellCacheName('ada')), undefined);
});

test('the first install has no identity and does not read another account cache', async () => {
  const caches = createMemoryCaches();
  await seed(caches, 'ada', 'secret');
  const calls = [];
  const shell = createShell({
    caches,
    fetchImpl: async () => {
      calls.push('fetch');
      return new Response('fresh', { status: 200 });
    },
  });
  await shell.start();
  assert.equal(shell.current(), '');
  assert.equal(await (await shell.handleFetch(PAGE)).text(), 'fresh');
  assert.deepEqual(calls, ['fetch']);
});

test('a fetch during startup waits for the restored identity', async () => {
  const caches = createMemoryCaches();
  const shell = createShell({ caches, fetchImpl: async () => new Response('network', { status: 200 }) });
  await shell.setIdentity('ada');
  await seed(caches, 'ada', 'ada-shell');
  const gate = holdIdentityRead(caches);
  const restarted = createShell({
    caches: gate.caches,
    fetchImpl: async () => new Response('network', { status: 200 }),
  });
  let resolved = false;
  const pending = restarted.handleFetch(PAGE).then((response) => {
    resolved = true;
    return response;
  });
  await gate.started;
  assert.equal(resolved, false);
  gate.release();
  assert.equal(await (await pending).text(), 'ada-shell');
});

test('an identity change during restore is not overwritten by the old value', async () => {
  const caches = createMemoryCaches();
  const shell = createShell({ caches, fetchImpl: async () => new Response('network', { status: 200 }) });
  await shell.setIdentity('ada');
  await seed(caches, 'ada', 'ada-shell');
  await seed(caches, 'grace', 'grace-shell');
  const gate = holdIdentityRead(caches);
  const restarted = createShell({
    caches: gate.caches,
    fetchImpl: async () => new Response('network', { status: 200 }),
  });
  const restore = restarted.start();
  await gate.started;
  const changed = restarted.setIdentity('grace');
  gate.release();
  await restore;
  await changed;
  assert.equal(restarted.current(), 'grace');
  assert.equal(await readIdentity(caches), 'grace');
  assert.equal(await (await restarted.handleFetch(PAGE)).text(), 'grace-shell');
});

test('overlapping clients keep the later identity', async () => {
  const caches = createMemoryCaches();
  const gate = holdFirstIdentityWrite(caches);
  const shell = createShell({ caches: gate.caches, fetchImpl: async () => new Response('x', { status: 200 }) });
  const first = shell.setIdentity('ada');
  await gate.started;
  const second = shell.setIdentity('grace');
  gate.release();
  await Promise.all([first, second]);
  assert.equal(shell.current(), 'grace');
  assert.equal(await readIdentity(caches), 'grace');
});

test('a corrupt stored identity is erased and not served', async () => {
  for (const corrupt of ['{"id":"ada"}', '!!!', ' ada', 'ada grace']) {
    const caches = createMemoryCaches();
    await seed(caches, 'ada', 'secret');
    const meta = await caches.open(SHELL_META_CACHE);
    await meta.put(SHELL_IDENTITY_URL, new Response(corrupt));
    const calls = [];
    const shell = createShell({
      caches,
      fetchImpl: async () => {
        calls.push('fetch');
        return new Response('fresh', { status: 200 });
      },
    });
    await shell.start();
    assert.equal(shell.current(), '', corrupt);
    assert.equal(await readIdentity(caches), null, corrupt);
    assert.equal(await (await shell.handleFetch(PAGE)).text(), 'fresh', corrupt);
    assert.deepEqual(calls, ['fetch'], corrupt);
  }
});

function holdIdentityRead(caches) {
  let release = () => {};
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let started;
  const startedPromise = new Promise((resolve) => {
    started = resolve;
  });
  return {
    started: startedPromise,
    release() { release(); },
    caches: {
      async open(name) {
        const cache = await caches.open(name);
        return {
          async match(request) {
            if (urlOf(request) === SHELL_IDENTITY_URL && name === SHELL_META_CACHE) {
              started();
              await gate;
            }
            return cache.match(request);
          },
          put: (request, response) => cache.put(request, response),
          delete: (request) => cache.delete(request),
        };
      },
      delete: (name) => caches.delete(name),
      keys: () => caches.keys(),
    },
  };
}

function holdFirstIdentityWrite(caches) {
  let release = () => {};
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let started;
  const startedPromise = new Promise((resolve) => {
    started = resolve;
  });
  let blocked = false;
  return {
    started: startedPromise,
    release() { release(); },
    caches: {
      async open(name) {
        const cache = await caches.open(name);
        return {
          match: (request) => cache.match(request),
          async put(request, response) {
            if (!blocked && urlOf(request) === SHELL_IDENTITY_URL) {
              blocked = true;
              started();
              await gate;
            }
            return cache.put(request, response);
          },
          delete: (request) => cache.delete(request),
        };
      },
      delete: (name) => caches.delete(name),
      keys: () => caches.keys(),
    },
  };
}

async function readIdentity(caches) {
  const meta = await caches.open(SHELL_META_CACHE);
  const hit = await meta.match(SHELL_IDENTITY_URL);
  return hit ? hit.text() : null;
}
