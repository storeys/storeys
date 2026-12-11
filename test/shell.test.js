import assert from 'node:assert/strict';
import { test } from 'node:test';

import { registerCache } from '../storeys/offline/register.js';
import {
  CLIENT_IDENTITY_PREFIX,
  createShell,
  fetchClientId,
  purgeOldShellCaches,
  SHELL_IDENTITY_URL,
  SHELL_META_CACHE,
  shellCacheName,
  shellMetaCache,
} from '../storeys/offline/shell.js';

const PAGE = 'https://app.test/example/offline.html';
const ADA = 'ada-tab';
const GRACE = 'grace-tab';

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
        async keys() {
          return [...bucket.keys()];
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

function network(body = 'network') {
  const calls = [];
  return {
    calls,
    async fetchImpl() {
      calls.push('fetch');
      return new Response(body, { status: 200 });
    },
  };
}

test('a restarted worker serves each client cache while offline', async () => {
  const caches = createMemoryCaches();
  const first = createShell({ caches, fetchImpl: async () => new Response('online', { status: 200 }) });
  await first.setIdentity(ADA, 'ada');
  await first.setIdentity(GRACE, 'grace');
  await seed(caches, 'ada', 'ada-shell');
  await seed(caches, 'grace', 'grace-shell');
  const restarted = createShell({
    caches,
    fetchImpl: async () => { throw new Error('offline'); },
  });
  await restarted.start();
  assert.equal(restarted.current(ADA), 'ada');
  assert.equal(restarted.current(GRACE), 'grace');
  assert.equal(await (await restarted.handleFetch(PAGE, ADA)).text(), 'ada-shell');
  assert.equal(await (await restarted.handleFetch(PAGE, GRACE)).text(), 'grace-shell');
});

test('a restarted worker follows one client rotate and does not serve the previous account', async () => {
  const caches = createMemoryCaches();
  const first = createShell({ caches, fetchImpl: async () => new Response('online', { status: 200 }) });
  await first.setIdentity(ADA, 'ada');
  await first.setIdentity(GRACE, 'grace');
  await seed(caches, 'ada', 'ada-shell');
  await seed(caches, 'grace', 'grace-shell');
  await first.setIdentity(ADA, 'grace');
  const restarted = createShell({
    caches,
    fetchImpl: async () => new Response('network', { status: 200 }),
  });
  await restarted.start();
  assert.equal(restarted.current(ADA), 'grace');
  assert.equal(restarted.current(GRACE), 'grace');
  assert.equal(await (await restarted.handleFetch(PAGE, ADA)).text(), 'grace-shell');
  assert.equal(await (await restarted.handleFetch(PAGE, GRACE)).text(), 'grace-shell');
});

test('restart after clear() drops that client and keeps another account', async () => {
  const caches = createMemoryCaches();
  const first = createShell({ caches, fetchImpl: async () => new Response('online', { status: 200 }) });
  await first.setIdentity(ADA, 'ada');
  await first.setIdentity(GRACE, 'grace');
  await seed(caches, 'ada', 'secret');
  await seed(caches, 'grace', 'grace-shell');
  await first.clear(ADA, 'ada');
  const restarted = createShell({
    caches,
    fetchImpl: async () => new Response('logged-out', { status: 200 }),
  });
  await restarted.start();
  assert.equal(restarted.current(ADA), '');
  assert.equal(await (await restarted.handleFetch(PAGE, ADA)).text(), 'logged-out');
  assert.equal(caches.bucket(shellCacheName('ada')), undefined);
  assert.equal(restarted.current(GRACE), 'grace');
  assert.equal(await (await restarted.handleFetch(PAGE, GRACE)).text(), 'grace-shell');
});

test('clear() keeps the account cache while another client still claims it', async () => {
  const caches = createMemoryCaches();
  const shell = createShell({ caches, fetchImpl: async () => new Response('network', { status: 200 }) });
  const other = 'ada-other';
  await shell.setIdentity(ADA, 'ada');
  await shell.setIdentity(other, 'ada');
  await seed(caches, 'ada', 'secret');
  await shell.clear(ADA, 'ada');
  assert.equal(shell.current(ADA), '');
  assert.equal(shell.current(other), 'ada');
  assert.equal(await (await shell.handleFetch(PAGE, other)).text(), 'secret');
  assert.ok(caches.bucket(shellCacheName('ada')));
  await shell.clear(other, 'ada');
  assert.equal(caches.bucket(shellCacheName('ada')), undefined);
});

test('the first install has no identity and does not read another account cache', async () => {
  const caches = createMemoryCaches();
  await seed(caches, 'ada', 'secret');
  const wire = network('fresh');
  const shell = createShell({ caches, fetchImpl: wire.fetchImpl });
  await shell.start();
  assert.deepEqual(shell.clients(), []);
  assert.equal(await (await shell.handleFetch(PAGE, ADA)).text(), 'fresh');
  assert.deepEqual(wire.calls, ['fetch']);
});

test('a client with no identity does not read or fill another account cache', async () => {
  const caches = createMemoryCaches();
  await seed(caches, 'ada', 'secret');
  const wire = network('fresh');
  const shell = createShell({ caches, fetchImpl: wire.fetchImpl });
  await shell.setIdentity(ADA, 'ada');
  assert.equal(await (await shell.handleFetch(PAGE, 'blank')).text(), 'fresh');
  assert.equal(await (await shell.handleFetch(PAGE, '')).text(), 'fresh');
  assert.equal(await (await shell.handleFetch(PAGE, ADA)).text(), 'secret');
  const ada = await caches.open(shellCacheName('ada'));
  assert.equal(await (await ada.match(PAGE)).text(), 'secret');
});

test('an identity change mid-session does not serve or store the previous account', async () => {
  const caches = createMemoryCaches();
  const missing = 'https://app.test/example/missing.html';
  await seed(caches, 'ada', 'ada-shell');
  await seed(caches, 'grace', 'grace-shell');
  let release = () => {};
  let startedFetch = () => {};
  const gate = new Promise((resolve) => { release = resolve; });
  const fetchStarted = new Promise((resolve) => { startedFetch = resolve; });
  const shell = createShell({
    caches,
    fetchImpl: () => {
      startedFetch();
      return gate.then(() => new Response('from-ada', { status: 200 }));
    },
  });
  await shell.setIdentity(ADA, 'ada');
  const pending = shell.handleFetch(missing, ADA);
  await fetchStarted;
  await shell.setIdentity(ADA, 'grace');
  release();
  assert.equal(await (await pending).text(), 'from-ada');
  assert.equal(await (await shell.handleFetch(PAGE, ADA)).text(), 'grace-shell');
  const grace = await caches.open(shellCacheName('grace'));
  assert.equal(await grace.match(missing), undefined);
  const ada = await caches.open(shellCacheName('ada'));
  assert.equal(await ada.match(missing), undefined);
  assert.equal(await (await ada.match(PAGE)).text(), 'ada-shell');
});

test('a navigation with only resultingClientId keeps the replaced client identity', async () => {
  const caches = createMemoryCaches();
  await seed(caches, 'ada', 'ada-shell');
  const wire = network('fresh');
  const shell = createShell({ caches, fetchImpl: wire.fetchImpl });
  await shell.setIdentity('old', 'ada');
  const navigation = fetchClientId({ clientId: '', resultingClientId: 'new', replacesClientId: 'old' });
  assert.deepEqual(navigation, { id: 'new', replaces: 'old' });
  await shell.adopt(navigation.id, navigation.replaces);
  assert.equal(shell.current('new'), 'ada');
  assert.equal(await (await shell.handleFetch(PAGE, navigation.id)).text(), 'ada-shell');
  assert.deepEqual(wire.calls, []);

  const opened = fetchClientId({ clientId: '', resultingClientId: 'brand-new' });
  assert.deepEqual(opened, { id: 'brand-new', replaces: '' });
  assert.equal(shell.current(opened.id), '');
  assert.equal(await (await shell.handleFetch(PAGE, opened.id)).text(), 'fresh');

  const subresource = fetchClientId({ clientId: ADA, resultingClientId: 'ignored', replacesClientId: 'old' });
  assert.deepEqual(subresource, { id: ADA, replaces: '' });
  await shell.setIdentity('new', 'grace');
  await shell.adopt('new', 'old');
  assert.equal(shell.current('new'), 'grace');
});

test('a fetch during startup waits for the restored identity', async () => {
  const caches = createMemoryCaches();
  const shell = createShell({ caches, fetchImpl: async () => new Response('network', { status: 200 }) });
  await shell.setIdentity(ADA, 'ada');
  await seed(caches, 'ada', 'ada-shell');
  const gate = holdMetaKeys(caches);
  const restarted = createShell({
    caches: gate.caches,
    fetchImpl: async () => new Response('network', { status: 200 }),
  });
  let resolved = false;
  const pending = restarted.handleFetch(PAGE, ADA).then((response) => {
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
  await shell.setIdentity(ADA, 'ada');
  await shell.setIdentity(GRACE, 'ida');
  await seed(caches, 'ada', 'ada-shell');
  await seed(caches, 'grace', 'grace-shell');
  await seed(caches, 'ida', 'ida-shell');
  const gate = holdMetaKeys(caches);
  const restarted = createShell({
    caches: gate.caches,
    fetchImpl: async () => new Response('network', { status: 200 }),
  });
  const restore = restarted.start();
  await gate.started;
  const changed = restarted.setIdentity(ADA, 'grace');
  gate.release();
  await restore;
  await changed;
  assert.equal(restarted.current(ADA), 'grace');
  assert.equal(restarted.current(GRACE), 'ida');
  assert.equal(await readClient(caches, ADA), 'grace');
  assert.equal(await readClient(caches, GRACE), 'ida');
  assert.equal(await (await restarted.handleFetch(PAGE, ADA)).text(), 'grace-shell');
  assert.equal(await (await restarted.handleFetch(PAGE, GRACE)).text(), 'ida-shell');
});

test('overlapping writes to one client keep the later identity, and two clients stay apart', async () => {
  const caches = createMemoryCaches();
  const gate = holdFirstClientWrite(caches);
  const shell = createShell({ caches: gate.caches, fetchImpl: async () => new Response('x', { status: 200 }) });
  const first = shell.setIdentity(ADA, 'ada');
  await gate.started;
  const second = shell.setIdentity(ADA, 'grace');
  const other = shell.setIdentity(GRACE, 'ada');
  gate.release();
  await Promise.all([first, second, other]);
  assert.equal(shell.current(ADA), 'grace');
  assert.equal(shell.current(GRACE), 'ada');
  assert.equal(await readClient(caches, ADA), 'grace');
  assert.equal(await readClient(caches, GRACE), 'ada');
});

test('shell cache namespaces stay apart, and an invalid namespace is rejected', async () => {
  assert.equal(shellCacheName('ada'), 'storeys-shell:default:v1:ada');
  assert.equal(shellMetaCache(), 'storeys-shell:default:meta');
  const caches = createMemoryCaches();
  const app = createShell({
    caches,
    namespace: 'abapanda',
    fetchImpl: async () => new Response('net', { status: 200 }),
  });
  const other = createShell({
    caches,
    namespace: 'abapanda-x',
    fetchImpl: async () => new Response('net', { status: 200 }),
  });
  await app.setIdentity('tab', 'ada');
  await other.setIdentity('tab', 'grace');
  await (await caches.open(shellCacheName('ada', 'abapanda'))).put(PAGE, new Response('ada-page'));
  await (await caches.open(shellCacheName('grace', 'abapanda-x'))).put(PAGE, new Response('grace-page'));
  await caches.open('storeys-shell:abapanda:v0:ada');
  await caches.open('storeys-shell:abapanda-x:v0:ada');
  const removed = await purgeOldShellCaches(caches, 'abapanda');
  assert.deepEqual(removed, ['storeys-shell:abapanda:v0:ada']);
  assert.ok(caches.bucket(shellCacheName('ada', 'abapanda')));
  assert.ok(caches.bucket(shellCacheName('grace', 'abapanda-x')));
  assert.ok(caches.bucket('storeys-shell:abapanda-x:v0:ada'));
  assert.equal(caches.bucket('storeys-shell:abapanda:v0:ada'), undefined);
  assert.equal(await (await app.handleFetch(PAGE, 'tab')).text(), 'ada-page');
  assert.equal(await (await other.handleFetch(PAGE, 'tab')).text(), 'grace-page');
  await app.clear('tab', 'ada');
  assert.equal(caches.bucket(shellCacheName('ada', 'abapanda')), undefined);
  assert.equal(await (await other.handleFetch(PAGE, 'tab')).text(), 'grace-page');
  for (const bad of ['Abapanda', 'aba_panda', 'abapanda!', 'a b', '']) {
    assert.throws(() => createShell({ caches, fetchImpl: async () => new Response('x'), namespace: bad }), /namespace/);
    await assert.rejects(registerCache({ script: '/sw.js', identity: 'ada', namespace: bad }), /namespace/);
  }
});

test('a corrupt stored identity is erased and a legacy global identity is not applied', async () => {
  for (const corrupt of ['{"id":"ada"}', '!!!', ' ada', 'ada grace']) {
    const caches = createMemoryCaches();
    await seed(caches, 'ada', 'secret');
    const meta = await caches.open(SHELL_META_CACHE);
    await meta.put(`${CLIENT_IDENTITY_PREFIX}${encodeURIComponent(ADA)}`, new Response(corrupt));
    await meta.put(SHELL_IDENTITY_URL, new Response('ada'));
    const wire = network('fresh');
    const shell = createShell({ caches, fetchImpl: wire.fetchImpl });
    await shell.start();
    assert.equal(shell.current(ADA), '', corrupt);
    assert.equal(await readClient(caches, ADA), null, corrupt);
    assert.equal(await readLegacy(caches), null, corrupt);
    assert.equal(await (await shell.handleFetch(PAGE, ADA)).text(), 'fresh', corrupt);
  }
});

function holdMetaKeys(caches) {
  let release = () => {};
  const gate = new Promise((resolve) => { release = resolve; });
  let started;
  const startedPromise = new Promise((resolve) => { started = resolve; });
  return {
    started: startedPromise,
    release() { release(); },
    caches: {
      async open(name) {
        const cache = await caches.open(name);
        return {
          match: (request) => cache.match(request),
          put: (request, response) => cache.put(request, response),
          delete: (request) => cache.delete(request),
          async keys() {
            if (name === SHELL_META_CACHE) {
              started();
              await gate;
            }
            return cache.keys();
          },
        };
      },
      delete: (name) => caches.delete(name),
      keys: () => caches.keys(),
    },
  };
}

function holdFirstClientWrite(caches) {
  let release = () => {};
  const gate = new Promise((resolve) => { release = resolve; });
  let started;
  const startedPromise = new Promise((resolve) => { started = resolve; });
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
            if (!blocked && urlOf(request).startsWith(CLIENT_IDENTITY_PREFIX)) {
              blocked = true;
              started();
              await gate;
            }
            return cache.put(request, response);
          },
          delete: (request) => cache.delete(request),
          keys: () => cache.keys(),
        };
      },
      delete: (name) => caches.delete(name),
      keys: () => caches.keys(),
    },
  };
}

async function readClient(caches, clientId) {
  const meta = await caches.open(SHELL_META_CACHE);
  const hit = await meta.match(`${CLIENT_IDENTITY_PREFIX}${encodeURIComponent(clientId)}`);
  return hit ? hit.text() : null;
}

async function readLegacy(caches) {
  const meta = await caches.open(SHELL_META_CACHE);
  const hit = await meta.match(SHELL_IDENTITY_URL);
  return hit ? hit.text() : null;
}
