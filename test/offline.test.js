import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Http404 } from '../storeys/http.js';
import { Connectivity } from '../storeys/offline/connectivity.js';
import { OfflineData } from '../storeys/offline/data.js';
import { WriteQueue } from '../storeys/offline/queue.js';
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
      if (!up) throw new TypeError('network down');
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
    transport: wire,
    store: new MemoryStore(),
    connectivity: net(true).connectivity,
  });
  await assert.rejects(data.post('/api/nope', { memo: 'x' }), /500/);
  assert.equal((await data.queue.list()).length, 0);
});

test('a cache miss offline is a 404', async () => {
  const data = new OfflineData({
    transport: transport(false),
    store: new MemoryStore(),
    connectivity: net(false).connectivity,
  });
  await assert.rejects(data.get('/api/receipts/'), Http404);
});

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
