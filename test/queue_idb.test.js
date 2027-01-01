import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indexedDB as fakeIndexedDB } from 'fake-indexeddb';

import { WriteQueue } from '../storeys/offline/queue.js';
import { IndexedDbStore } from '../storeys/offline/store.js';

test('two IndexedDB connections cannot drop each other queue writes', async () => {
  const name = `storeys-queue-${crypto.randomUUID()}`;
  const left = new IndexedDbStore({ name, factory: fakeIndexedDB });
  const right = new IndexedDbStore({ name, factory: fakeIndexedDB });
  const a = new WriteQueue(left, { key: 'storeys:outbox:ada' });
  const b = new WriteQueue(right, { key: 'storeys:outbox:ada' });

  await a.enqueue({ path: '/1' });
  await b.enqueue({ path: '/2' });
  assert.deepEqual((await a.list()).map((item) => item.path), ['/1', '/2']);

  const ops = [];
  for (let i = 0; i < 8; i += 1) {
    ops.push(a.enqueue({ path: `/a/${i}` }));
    ops.push(b.enqueue({ path: `/b/${i}` }));
  }
  await Promise.all(ops);
  const concurrent = (await b.list()).map((item) => item.path);
  assert.equal(concurrent.length, 18);
  assert.deepEqual(concurrent.slice(0, 2), ['/1', '/2']);
  assert.deepEqual([...concurrent.slice(2)].sort(), [
    ...Array.from({ length: 8 }, (_, i) => `/a/${i}`),
    ...Array.from({ length: 8 }, (_, i) => `/b/${i}`),
  ].sort());

  const drop = (await a.list()).find((item) => item.path === '/a/0');
  await Promise.all([
    b.remove(drop.id),
    a.enqueue({ path: '/added' }),
  ]);
  const afterRemove = (await a.list()).map((item) => item.path);
  assert.equal(afterRemove.includes('/a/0'), false);
  assert.equal(afterRemove.includes('/added'), true);
  assert.equal(afterRemove.at(-1) === '/added' || afterRemove.includes('/added'), true);

  await left.set('storeys:outbox:ada', [
    { id: 'old-1', method: 'POST', path: '/legacy', body: null, identity: 'ada', createdAt: 1 },
  ]);
  await b.enqueue({ path: '/after-legacy' });
  const migrated = (await a.list()).map((item) => item.path);
  const legacyAt = migrated.indexOf('/legacy');
  const afterAt = migrated.indexOf('/after-legacy');
  assert.equal(legacyAt >= 0 && afterAt === legacyAt + 1, true);

  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  const replay = a.replay(async (item) => {
    if (item.path === '/1') {
      entered();
      await gate;
    }
  });
  await started;
  await b.enqueue({ path: '/during-replay' });
  release();
  await replay;
  assert.deepEqual((await b.list()).map((item) => item.path), ['/during-replay']);

  await a.enqueue({ path: '/before-clear' });
  const clearing = b.clear();
  const adding = a.enqueue({ path: '/after-clear' });
  await Promise.all([clearing, adding]);
  const settled = (await a.list()).map((item) => item.path);
  assert.ok(settled.length === 0 || settled.join() === '/after-clear');

  left._db?.close();
  right._db?.close();
  await new Promise((resolve, reject) => {
    const request = fakeIndexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
});
