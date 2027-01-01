import assert from 'node:assert/strict';
import { test } from 'node:test';

import { changedOperations, pkFromSource } from '../storeys/forms.js';

test('changedOperations emits only modified existing records', () => {
  const groups = [
    { source: '/api/receipts/1/', fields: { payee: 'Juniper Foods', csrfmiddlewaretoken: 'x' } },
    { source: '/api/lines/11/', fields: { account: '45', amount: '4.00' } },
    { source: '/api/lines/12/', fields: { account: '89', amount: '0.50' } },
  ];
  const originals = {
    '/api/receipts/1/': { payee: 'Blue Bottle' },
    '/api/lines/11/': { account: 45, amount: '4.00' },
    '/api/lines/12/': { account: 67, amount: '0.50' },
  };
  assert.deepEqual(changedOperations(groups, originals), [
    { method: 'PATCH', url: '/api/receipts/1/', data: { payee: 'Juniper Foods' } },
    { method: 'PATCH', url: '/api/lines/12/', data: { account: 89 } },
  ]);
});

test('changedOperations posts a collection URL with no PK', () => {
  const ops = changedOperations(
    [{ source: '/api/lines/', fields: { account: '12', amount: '1.00' } }],
    { '/api/lines/': {} },
  );
  assert.equal(ops[0].method, 'POST');
  assert.equal(ops[0].url, '/api/lines/');
});

test('pkFromSource reads the last path segment', () => {
  assert.equal(pkFromSource('/api/receipts/1/'), 1);
  assert.equal(pkFromSource('/api/lines/'), null);
});
