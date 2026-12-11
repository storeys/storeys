import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DataClient, NetworkError, RequestError } from '../storeys/data/client.js';
import { Http404 } from '../storeys/http.js';
import { Connectivity } from '../storeys/offline/connectivity.js';
import { OfflineData } from '../storeys/offline/data.js';
import { identityKey } from '../storeys/offline/identity.js';
import { WriteQueue } from '../storeys/offline/queue.js';
import { registerCache } from '../storeys/offline/register.js';
import { IndexedDbStore, MemoryStore } from '../storeys/offline/store.js';

const RECEIPTS = [
  { id: 1, title: 'Coffee', memo: '' },
  { id: 2, title: 'Paper', memo: '' },
];

function transport(online = true) {
  const calls = [];
  let up = online;
  const api = {
    calls,
    setOnline(value) { up = value; },
    get(path) { return api.request(path, { method: 'GET' }); },
    post(path, body) { return api.request(path, { method: 'POST', body }); },
    async request(path, { method = 'GET', body = null } = {}) {
      calls.push({ path, method, body });
      if (!up) throw new NetworkError('network down');
      if (method === 'GET' && path === '/api/receipts/') return structuredClone(RECEIPTS);
      if (method === 'POST' && path === '/api/receipts/1/') return { ok: true, body };
      const error = new Error(`HTTP 500 for ${path}`);
      error.status = 500;
      throw error;
    },
  };
  return api;
}

function net(online = true) {
  const target = new EventTarget();
  const connectivity = new Connectivity({ target }).start();
  connectivity.setOnline(online);
  return { target, connectivity };
}

test('MemoryStore clones values and lists keys by prefix', async () => {
  const store = new MemoryStore();
  const value = { n: 1 };
  await store.set('storeys:cache:/a', value);
  value.n = 2;
  assert.deepEqual(await store.get('storeys:cache:/a'), { n: 1 });
  assert.equal(await store.get('missing'), null);
  assert.deepEqual(await store.keys('storeys:cache:'), ['storeys:cache:/a']);
  await store.delete('storeys:cache:/a');
  assert.deepEqual(await store.keys(''), []);
});

test('IndexedDbStore explains a missing IndexedDB', async () => {
  await assert.rejects(new IndexedDbStore().get('a'), /IndexedDB/);
});

test('queue mutations on one key do not drop a concurrent write', async () => {
  const store = delayedStore();
  const queue = new WriteQueue(store);
  const count = 12;
  await Promise.all(Array.from({ length: count }, (_, index) => queue.enqueue({ path: `/n/${index}` })));
  assert.deepEqual((await queue.list()).map((item) => item.path), Array.from({ length: count }, (_, index) => `/n/${index}`));

  const drop = (await queue.list()).find((item) => item.path === '/n/1');
  await Promise.all([
    queue.remove(drop.id),
    queue.enqueue({ path: '/added' }),
  ]);
  assert.deepEqual((await queue.list()).map((item) => item.path), [
    '/n/0',
    ...Array.from({ length: count - 2 }, (_, index) => `/n/${index + 2}`),
    '/added',
  ]);

  const shared = delayedStore();
  const first = new WriteQueue(shared, { key: 'shared' });
  const second = new WriteQueue(shared, { key: 'shared' });
  await Promise.all([
    first.enqueue({ path: '/a' }),
    second.enqueue({ path: '/b' }),
    first.clear(),
    second.enqueue({ path: '/c' }),
    first.enqueue({ path: '/d' }),
  ]);
  assert.deepEqual((await second.list()).map((item) => item.path), ['/c', '/d']);

  const split = delayedStore();
  const left = new WriteQueue(split, { key: 'left' });
  const right = new WriteQueue(split, { key: 'right' });
  await Promise.all([
    left.enqueue({ path: '/l1' }),
    right.enqueue({ path: '/r1' }),
    left.enqueue({ path: '/l2' }),
    right.enqueue({ path: '/r2' }),
  ]);
  assert.deepEqual((await left.list()).map((item) => item.path), ['/l1', '/l2']);
  assert.deepEqual((await right.list()).map((item) => item.path), ['/r1', '/r2']);

  const flushed = new WriteQueue(new MemoryStore());
  await flushed.enqueue({ path: '/a' });
  await flushed.enqueue({ path: '/b' });
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  const replay = flushed.replay(async (item) => {
    if (item.path === '/a') {
      entered();
      await gate;
    }
  });
  await started;
  await flushed.enqueue({ path: '/c' });
  open();
  const sent = await replay;
  assert.deepEqual(sent.map((item) => item.path), ['/a', '/b']);
  assert.deepEqual((await flushed.list()).map((item) => item.path), ['/c']);

  const memory = new MemoryStore();
  let fail = true;
  const flaky = new WriteQueue({
    async get(key) { return memory.get(key); },
    async set(key, value) {
      if (fail) {
        fail = false;
        throw new Error('disk');
      }
      return memory.set(key, value);
    },
    async delete(key) { return memory.delete(key); },
  });
  await assert.rejects(flaky.enqueue({ path: '/bad' }), /disk/);
  await flaky.enqueue({ path: '/ok' });
  assert.deepEqual((await flaky.list()).map((item) => item.path), ['/ok']);
});

function delayedStore() {
  const memory = new MemoryStore();
  const pause = () => new Promise((resolve) => setTimeout(resolve, 2));
  return {
    async get(key) { await pause(); return memory.get(key); },
    async set(key, value) { await pause(); return memory.set(key, value); },
    async delete(key) { await pause(); return memory.delete(key); },
  };
}

test('the queue replays in order and keeps the failed tail', async () => {
  const queue = new WriteQueue(new MemoryStore());
  await queue.enqueue({ path: '/api/receipts/1/', body: { memo: 'a' } });
  await queue.enqueue({ path: '/api/receipts/2/', body: { memo: 'b' } });
  const sent = [];
  await assert.rejects(queue.replay(async (item) => {
    sent.push(item.path);
    if (item.path.endsWith('2/')) {
      const error = new Error('HTTP 500');
      error.status = 500;
      throw error;
    }
  }), /500/);
  assert.deepEqual(sent, ['/api/receipts/1/', '/api/receipts/2/']);
  const left = await queue.list();
  assert.deepEqual(left.map((item) => item.path), ['/api/receipts/2/']);
});

test('offline reads come from the store and writes queue until reconnect', async () => {
  const wire = transport(true);
  const { connectivity } = net(true);
  const data = new OfflineData({
    identity: 'ada',
    transport: wire,
    store: new MemoryStore(),
    connectivity,
  }).start();
  assert.deepEqual(await data.get('/api/receipts/'), RECEIPTS);

  connectivity.setOnline(false);
  wire.setOnline(false);
  const queued = await data.post('/api/receipts/1/', { memo: 'latte' });
  assert.equal(queued.queued, true);
  assert.equal(wire.calls.filter((call) => call.method === 'POST').length, 0);
  const cached = await data.get('/api/receipts/');
  assert.equal(cached.find((row) => row.id === 1).memo, 'latte');
  assert.equal((await data.queue.list()).length, 1);

  wire.setOnline(true);
  connectivity.setOnline(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(wire.calls.filter((call) => call.method === 'POST').length, 1);
  assert.deepEqual(wire.calls.at(-1).body, { memo: 'latte' });
  assert.equal((await data.queue.list()).length, 0);
});

test('an HTTP error is not queued', async () => {
  const wire = transport(true);
  const data = new OfflineData({
    identity: 'ada',
    transport: wire,
    store: new MemoryStore(),
    connectivity: net(true).connectivity,
  });
  await assert.rejects(data.post('/api/nope', { memo: 'x' }), /500/);
  assert.equal((await data.queue.list()).length, 0);
});

test('a cache miss offline is a 404', async () => {
  const data = new OfflineData({
    identity: 'ada',
    transport: transport(false),
    store: new MemoryStore(),
    connectivity: net(false).connectivity,
  });
  await assert.rejects(data.get('/api/receipts/'), Http404);
});

function scopedTransport() {
  const calls = [];
  return {
    calls,
    online: true,
    get(path) { return this.request(path, { method: 'GET' }); },
    post(path, body) { return this.request(path, { method: 'POST', body }); },
    async request(path, { method = 'GET', body = null } = {}) {
      calls.push({ path, method, body });
      if (!this.online) throw new NetworkError('network down');
      if (method === 'GET') return [{ id: 1, title: path, secret: 'ada-secret' }];
      return { ok: true, body };
    },
  };
}

async function accountMatrix(store) {
  const wire = scopedTransport();
  const { connectivity } = net(true);
  const cleared = [];
  const rotated = [];
  const data = new OfflineData({
    identity: 'ada',
    transport: wire,
    store,
    connectivity,
    shell: {
      async clear(id) { cleared.push(id); },
      async rotate(id) { rotated.push(id); },
    },
  }).start();
  await data.get('/api/receipts/');
  connectivity.setOnline(false);
  wire.online = false;
  await data.post('/api/receipts/1/', { memo: 'from-ada' });
  assert.equal((await data.queue.list()).length, 1);
  assert.equal((await data.get('/api/receipts/'))[0].memo, 'from-ada');

  await data.rotate({ id: 'grace' });
  assert.equal(data.identity, identityKey('grace'));
  assert.deepEqual(rotated, [identityKey('grace')]);
  await assert.rejects(data.get('/api/receipts/'), Http404);
  assert.equal((await data.queue.list()).length, 0);
  wire.online = true;
  connectivity.setOnline(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(wire.calls.filter((call) => call.method === 'POST').length, 0);
  const adaQueue = await new WriteQueue(store, { key: `storeys:outbox:${identityKey('ada')}` }).list();
  assert.equal(adaQueue.length, 1);
  assert.equal(adaQueue[0].identity, identityKey('ada'));
  assert.equal(adaQueue[0].body.memo, 'from-ada');

  await data.get('/api/receipts/');
  assert.equal((await store.keys(`storeys:cache:${identityKey('grace')}:`)).length, 1);

  connectivity.setOnline(false);
  wire.online = false;
  await data.rotate('ada');
  await data.clear();
  assert.deepEqual(cleared, [identityKey('ada')]);
  assert.equal((await data.queue.list()).length, 0);
  await assert.rejects(data.get('/api/receipts/'), Http404);
  assert.equal((await store.keys(`storeys:cache:${identityKey('ada')}:`)).length, 0);
  assert.equal((await store.keys(`storeys:cache:${identityKey('grace')}:`)).length, 1);
}

test('identity isolates MemoryStore reads, writes, logout, and a switch', async () => {
  await accountMatrix(new MemoryStore());
});

test('a missing identity is rejected', async () => {
  const store = new MemoryStore();
  const wire = scopedTransport();
  for (const identity of [undefined, null, '', { name: 'no-id' }]) {
    assert.throws(() => new OfflineData({ identity, transport: wire, store }), /identity is required/);
    await assert.rejects(registerCache({ script: '/sw.js', identity }), /identity is required/);
  }
  assert.equal(identityKey(0), '0');
  assert.equal(identityKey({ userId: 'ada' }), 'ada');
  assert.equal(identityKey({ pk: 'ada/bob' }), 'ada%2Fbob');
  assert.equal(await registerCache({ script: '/sw.js', identity: 'ada' }), null);
});

test('a foreign queued write is not replayed for the current account', async () => {
  const store = new MemoryStore();
  const wire = scopedTransport();
  const data = new OfflineData({ identity: 'ada', transport: wire, store });
  await new WriteQueue(store, { key: `storeys:outbox:${identityKey('ada')}` }).enqueue({
    path: '/api/receipts/1/',
    body: { memo: 'grace' },
    identity: identityKey('grace'),
  });
  await new WriteQueue(store, { key: `storeys:outbox:${identityKey('ada')}` }).enqueue({
    path: '/api/receipts/1/',
    body: { memo: 'ada' },
    identity: identityKey('ada'),
  });
  const sent = await data.replay();
  assert.deepEqual(sent.map((item) => item.body.memo), ['ada']);
  const left = await data.queue.list();
  assert.deepEqual(left.map((item) => item.body.memo), ['grace']);
});

test('construction errors are not queued, and a poisoned entry does not block replay', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const client = new DataClient({ fetchImpl });
  const online = new OfflineData({
    identity: 'ada',
    transport: client,
    store: new MemoryStore(),
    connectivity: net(true).connectivity,
  });
  const offline = new OfflineData({
    identity: 'ada',
    transport: client,
    store: new MemoryStore(),
    connectivity: net(false).connectivity,
  });
  const circular = {};
  circular.self = circular;
  for (const data of [online, offline]) {
    for (const body of [{ n: 1n }, circular, { toJSON() { throw new TypeError('toJSON'); } }]) {
      await assert.rejects(data.post('/api/receipts/1/', body), RequestError);
      assert.equal((await data.queue.list()).length, 0);
    }
  }
  assert.equal(calls.length, 0);

  const queued = await online.post('/api/receipts/1/', { memo: 'later' });
  assert.equal(queued.queued, undefined);
  const down = new DataClient({
    fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
  });
  const flaky = new OfflineData({
    identity: 'ada',
    transport: down,
    store: new MemoryStore(),
    connectivity: net(true).connectivity,
  });
  assert.equal((await flaky.post('/api/receipts/1/', { memo: 'latte' })).queued, true);

  for (const status of [400, 401, 403, 404, 409, 422, 500, 503]) {
    const http = new DataClient({ fetchImpl: async () => new Response('', { status }) });
    const data = new OfflineData({ identity: 'ada', transport: http, store: new MemoryStore() });
    await assert.rejects(data.post('/x', { a: 1 }));
    assert.equal((await data.queue.list()).length, 0);
  }

  const seen = [];
  const selective = {
    build(path, { body } = {}) {
      if (body?.poison) throw new RequestError('poison');
    },
    get(path) { return this.request(path, { method: 'GET' }); },
    post(path, body) { return this.request(path, { method: 'POST', body }); },
    async request(path, options = {}) {
      this.build(path, options);
      if (path === '/down') throw new NetworkError('down');
      if (options.body?.status) {
        const error = new Error(`HTTP ${options.body.status}`);
        error.status = options.body.status;
        throw error;
      }
      seen.push(path);
      return { ok: true };
    },
  };
  const store = new MemoryStore();
  const data = new OfflineData({ identity: 'ada', transport: selective, store });
  const key = `storeys:outbox:${identityKey('ada')}`;
  const queue = new WriteQueue(store, { key });
  await queue.enqueue({ method: 'POST', path: '/poison', body: { poison: true }, identity: identityKey('ada') });
  await queue.enqueue({ method: 'POST', path: '/ok', body: { memo: 'ok' }, identity: identityKey('ada') });
  await queue.enqueue({ method: 'POST', path: '/down', body: { memo: 'stop' }, identity: identityKey('ada') });
  await queue.enqueue({ method: 'POST', path: '/after-down', body: { memo: 'no' }, identity: identityKey('ada') });
  await assert.rejects(data.replay(), NetworkError);
  assert.deepEqual(seen, ['/ok']);
  const left = (await data.queue.list()).map((item) => item.path);
  assert.deepEqual(left, ['/poison', '/down', '/after-down']);

  await queue.remove((await queue.list()).find((item) => item.path === '/down').id);
  await queue.remove((await queue.list()).find((item) => item.path === '/after-down').id);
  await queue.enqueue({ method: 'POST', path: '/rejected', body: { status: 500 }, identity: identityKey('ada') });
  await queue.enqueue({ method: 'POST', path: '/after-http', body: { memo: 'tail' }, identity: identityKey('ada') });
  await assert.rejects(data.replay(), /500/);
  assert.equal(seen.includes('/after-http'), false);
  assert.ok((await data.queue.list()).some((item) => item.path === '/after-http'));
});

test('clear() and rotate() cancel an in-flight replay', async () => {
  const store = new MemoryStore();
  const data = hangingData(store);
  await data.queue.enqueue({
    method: 'POST',
    path: '/api/receipts/1/',
    body: { memo: 'ada' },
    identity: identityKey('ada'),
  });
  const entered = data.nextRequest();
  const replay = data.replay();
  const outcome = replay.then(() => null, (err) => err);
  await entered;
  await data.clear();
  assert.equal((await outcome).name, 'AbortError');
  assert.equal(data.successes, 0);
  assert.equal((await data.queue.list()).length, 0);

  await data.queue.enqueue({
    method: 'POST',
    path: '/api/receipts/1/',
    body: { memo: 'ada' },
    identity: identityKey('ada'),
  });
  const enteredAgain = data.nextRequest();
  const again = data.replay();
  const againOutcome = again.then(() => null, (err) => err);
  await enteredAgain;
  await data.rotate('grace');
  assert.equal((await againOutcome).name, 'AbortError');
  assert.equal(data.successes, 0);
  assert.equal((await data.queue.list()).length, 0);
  const adaLeft = await new WriteQueue(store, { key: `storeys:outbox:${identityKey('ada')}` }).list();
  assert.equal(adaLeft.length, 1);
});

test('two replays send each entry at most once', async () => {
  const store = new MemoryStore();
  const data = hangingData(store);
  await data.queue.enqueue({
    method: 'POST',
    path: '/api/receipts/1/',
    body: { memo: 'once' },
    identity: identityKey('ada'),
  });
  const entered = data.nextRequest();
  const first = data.replay();
  const firstOutcome = first.then(() => null, (err) => err);
  await entered;
  data.allow = true;
  const second = data.replay();
  assert.equal((await firstOutcome).name, 'AbortError');
  await second;
  assert.equal(data.successes, 1);
  assert.equal((await data.queue.list()).length, 0);
});

test('an entry removed during replay is not sent, and a new write is', async () => {
  const store = new MemoryStore();
  const seen = [];
  const data = new OfflineData({
    identity: 'ada',
    transport: {
      async request(path) {
        if (path === '/first') {
          const second = (await data.queue.list()).find((item) => item.path === '/second');
          await data.queue.remove(second.id);
          await data.queue.enqueue({
            method: 'POST',
            path: '/third',
            body: { memo: 'new' },
            identity: identityKey('ada'),
          });
        }
        seen.push(path);
        return { ok: true };
      },
    },
    store,
  });
  await data.queue.enqueue({ method: 'POST', path: '/first', body: { memo: 'a' }, identity: identityKey('ada') });
  await data.queue.enqueue({ method: 'POST', path: '/second', body: { memo: 'b' }, identity: identityKey('ada') });
  await data.replay();
  assert.deepEqual(seen, ['/first', '/third']);
  assert.equal((await data.queue.list()).length, 0);
});

test('an in-flight fetch is aborted when replay is cancelled', async () => {
  let signal;
  const fetchImpl = (url, init) => new Promise((resolve, reject) => {
    signal = init.signal;
    const abort = () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    };
    if (init.signal?.aborted) abort();
    else init.signal?.addEventListener('abort', abort, { once: true });
  });
  const data = new OfflineData({
    identity: 'ada',
    transport: new DataClient({ fetchImpl }),
    store: new MemoryStore(),
  });
  await data.queue.enqueue({
    method: 'POST',
    path: '/api/receipts/1/',
    body: { memo: 'ada' },
    identity: identityKey('ada'),
  });
  const replay = data.replay();
  const outcome = replay.then(() => null, (err) => err);
  while (!signal) await new Promise((resolve) => setTimeout(resolve, 0));
  await data.clear();
  assert.equal((await outcome).name, 'AbortError');
  assert.equal(signal.aborted, true);
});

function hangingData(store) {
  const waiters = [];
  const data = new OfflineData({
    identity: 'ada',
    transport: {
      request(path, { signal } = {}) {
        if (data.allow) {
          data.successes += 1;
          return Promise.resolve({ ok: true });
        }
        return new Promise((resolve, reject) => {
          waiters.shift()?.();
          const abort = () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          };
          if (signal?.aborted) abort();
          else signal?.addEventListener('abort', abort, { once: true });
        });
      },
    },
    store,
  });
  data.allow = false;
  data.successes = 0;
  data.nextRequest = () => new Promise((resolve) => { waiters.push(resolve); });
  return data;
}

test('connectivity follows window events and setOnline', async () => {
  const target = new EventTarget();
  target.navigator = { onLine: true };
  const connectivity = new Connectivity({ target }).start();
  const seen = [];
  connectivity.addEventListener('offline', () => seen.push('offline'));
  connectivity.addEventListener('online', () => seen.push('online'));
  target.dispatchEvent(new Event('offline'));
  assert.equal(connectivity.online, false);
  connectivity.setOnline(true);
  assert.deepEqual(seen, ['offline', 'online']);
});
