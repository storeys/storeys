import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indexedDB as fakeIndexedDB } from 'fake-indexeddb';

import { IndexedDbStore } from '../storeys/offline/store.js';

function openRaw(name, version) {
  return new Promise((resolve, reject) => {
    const request = fakeIndexedDB.open(name, version);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

test('an old connection that closes lets the upgrade finish', async () => {
  const name = `upgrade-close-${crypto.randomUUID()}`;
  const old = await openRaw(name, 1);
  old.onversionchange = () => old.close();
  const store = new IndexedDbStore({ name, factory: fakeIndexedDB, upgradeTimeout: 1000 });
  await store.set('a', 1);
  assert.equal(await store.get('a'), 1);
  store._db.close();
});

test('an old connection that stays open reports blocked and does not hang', async () => {
  const name = `upgrade-block-${crypto.randomUUID()}`;
  const old = await openRaw(name, 1);
  const store = new IndexedDbStore({ name, factory: fakeIndexedDB, upgradeTimeout: 80 });
  const events = [];
  store.addEventListener('blocked', (event) => events.push(event.detail.version));
  const started = Date.now();
  await assert.rejects(store.get('a'), (error) => error.name === 'BlockedError' && /close other tabs/i.test(error.message));
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual(events, [2]);
  old.close();
});

test('versionchange closes this connection and the next read reopens it', async () => {
  const name = `upgrade-reopen-${crypto.randomUUID()}`;
  const store = new IndexedDbStore({ name, factory: fakeIndexedDB, upgradeTimeout: 1000 });
  await store.set('a', 1);
  const events = [];
  store.addEventListener('versionchange', () => events.push('closed'));
  store._db.onversionchange();
  assert.deepEqual(events, ['closed']);
  assert.equal(store._db, null);
  assert.equal(await store.get('a'), 1);
  store._db.close();
});

test('versionchange closes the connection and a later open is clean', async () => {
  const name = `upgrade-watch-${crypto.randomUUID()}`;
  const store = new IndexedDbStore({ name, factory: fakeIndexedDB, upgradeTimeout: 1000 });
  await store.set('a', 1);
  const closed = new Promise((resolve) => store.addEventListener('versionchange', () => resolve(), { once: true }));
  const higher = fakeIndexedDB.open(name, 3);
  higher.onupgradeneeded = () => {};
  await new Promise((resolve, reject) => {
    higher.onsuccess = () => resolve();
    higher.onerror = () => reject(higher.error);
  });
  await closed;
  await assert.rejects(store.get('a'));
  higher.result.close();
});

test('two current clients open the same database', async () => {
  const name = `upgrade-two-${crypto.randomUUID()}`;
  const left = new IndexedDbStore({ name, factory: fakeIndexedDB, upgradeTimeout: 1000 });
  const right = new IndexedDbStore({ name, factory: fakeIndexedDB, upgradeTimeout: 1000 });
  await Promise.all([left.set('k', 'left'), right.set('k', 'right')]);
  assert.equal(await left.get('k'), 'right');
  left._db.close();
  right._db.close();
});
