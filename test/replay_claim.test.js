import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indexedDB as fakeIndexedDB } from 'fake-indexeddb';

import { OfflineData } from '../storeys/offline/data.js';
import { IndexedDbStore } from '../storeys/offline/store.js';
import { MemoryStore } from '../storeys/offline/store.js';

function transport(gate) {
  const sent = [];
  return {
    sent,
    async request(path, { headers } = {}) {
      sent.push({ path, key: headers?.['Idempotency-Key'] });
      if (gate && path === gate.path) await gate.wait();
      if (path === '/fail') {
        const error = new Error('down');
        error.name = 'NetworkError';
        throw error;
      }
      return { ok: true };
    },
    get() { return []; },
  };
}

test('two connections replay each queued write once', async () => {
  const name = `replay-${crypto.randomUUID()}`;
  const left = new IndexedDbStore({ name, factory: fakeIndexedDB });
  const right = new IndexedDbStore({ name, factory: fakeIndexedDB });
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  let opened;
  const started = new Promise((resolve) => { opened = resolve; });
  const wireA = {
    sent: [],
    async request(path, { headers } = {}) {
      this.sent.push({ path, key: headers['Idempotency-Key'] });
      if (this.sent.length === 1) {
        opened();
        await waiting;
      }
      return { ok: true };
    },
    get() { return []; },
  };
  const wireB = transport();
  const a = new OfflineData({ identity: 'ada', transport: wireA, store: left, locks: null, leaseMs: 5000, now: () => 1000 });
  const b = new OfflineData({ identity: 'ada', transport: wireB, store: right, locks: null, leaseMs: 5000, now: () => 1000 });
  const item = await a.queue.enqueue({ path: '/a', identity: a.identity });
  await a.queue.enqueue({ path: '/b', identity: a.identity });
  const first = a.replay();
  await started;
  const second = await b.replay();
  assert.deepEqual(second, []);
  release();
  const sent = await first;
  assert.deepEqual(sent.map((row) => row.path), ['/a', '/b']);
  assert.deepEqual(wireB.sent, []);
  assert.deepEqual(wireA.sent.map((row) => row.path), ['/a', '/b']);
  assert.equal(wireA.sent[0].key, item.idempotencyKey);
  assert.deepEqual((await b.queue.list()).map((row) => row.path), []);
  left._db.close();
  right._db.close();
});

test('a dead claim expires and the same key is retried in order', async () => {
  const name = `replay-expire-${crypto.randomUUID()}`;
  const left = new IndexedDbStore({ name, factory: fakeIndexedDB });
  const right = new IndexedDbStore({ name, factory: fakeIndexedDB });
  let now = 1000;
  const a = new OfflineData({
    identity: 'ada',
    transport: {
      async request() { return new Promise(() => {}); },
      get() { return []; },
    },
    store: left,
    locks: null,
    leaseMs: 30,
    now: () => now,
  });
  const seen = [];
  const b = new OfflineData({
    identity: 'ada',
    transport: {
      async request(path, { headers } = {}) {
        seen.push({ path, key: headers['Idempotency-Key'] });
        return { ok: true };
      },
      get() { return []; },
    },
    store: right,
    locks: null,
    leaseMs: 30,
    now: () => now,
  });
  const first = await a.queue.enqueue({ path: '/a', identity: a.identity });
  const second = await a.queue.enqueue({ path: '/b', identity: a.identity });
  await a.queue.claim(first.id, { owner: 'dead-tab', ttl: 30, now });
  await a.queue.claim(second.id, { owner: 'dead-tab', ttl: 30, now });
  assert.deepEqual(await b.replay(), []);
  now = 5000;
  const sent = await b.replay();
  assert.deepEqual(sent.map((row) => row.path), ['/a', '/b']);
  assert.deepEqual(seen.map((row) => row.key), [first.idempotencyKey, second.idempotencyKey]);
  left._db.close();
  right._db.close();
});

test('a failed replay keeps the item and retries the same idempotency key', async () => {
  const store = new MemoryStore();
  let fail = true;
  const seen = [];
  const data = new OfflineData({
    identity: 'ada',
    locks: null,
    transport: {
      async request(path, { headers } = {}) {
        seen.push(headers['Idempotency-Key']);
        if (fail) {
          const error = new Error('down');
          error.name = 'NetworkError';
          throw error;
        }
        return { ok: true };
      },
      get() { return []; },
    },
    store,
  });
  const item = await data.queue.enqueue({ path: '/fail', identity: data.identity });
  await data.queue.enqueue({ path: '/after', identity: data.identity });
  await assert.rejects(data.replay(), { name: 'NetworkError' });
  assert.deepEqual((await data.queue.list()).map((row) => row.path), ['/fail', '/after']);
  fail = false;
  const sent = await data.replay();
  assert.deepEqual(sent.map((row) => row.path), ['/fail', '/after']);
  assert.deepEqual(seen, [item.idempotencyKey, item.idempotencyKey, sent[1].idempotencyKey]);
});

test('web locks let only one tab replay at a time', async () => {
  const store = new MemoryStore();
  const chains = new Map();
  const locks = {
    request(name, run) {
      const previous = chains.get(name) || Promise.resolve();
      const current = previous.then(() => run({ name }), () => run({ name }));
      chains.set(name, current.then(() => {}, () => {}));
      return current;
    },
  };
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  let opened;
  const started = new Promise((resolve) => { opened = resolve; });
  const wire = {
    sent: [],
    async request(path) {
      this.sent.push(path);
      if (path === '/a') {
        opened();
        await waiting;
      }
      return { ok: true };
    },
    get() { return []; },
  };
  const otherSent = [];
  const a = new OfflineData({ identity: 'ada', transport: wire, store, locks });
  const b = new OfflineData({
    identity: 'ada',
    transport: {
      async request(path) { otherSent.push(path); return { ok: true }; },
      get() { return []; },
    },
    store,
    locks,
  });
  await a.queue.enqueue({ path: '/a', identity: a.identity });
  const first = a.replay();
  await started;
  let secondDone = false;
  const second = b.replay().then((rows) => { secondDone = true; return rows; });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(secondDone, false);
  release();
  await first;
  const rows = await second;
  assert.deepEqual(wire.sent, ['/a']);
  assert.deepEqual(otherSent, []);
  assert.deepEqual(rows, []);
});
