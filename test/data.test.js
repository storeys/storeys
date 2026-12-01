import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DataClient, MemoryData } from '../storeys/data/client.js';
import { Http404, PermissionDenied } from '../storeys/http.js';

test('POST sends the CSRF header and parses JSON', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const client = new DataClient({
    fetchImpl,
    baseUrl: 'https://api.example',
    csrfToken: () => 'tok',
  });
  const body = await client.post('/receipts/', { memo: 'x' });
  assert.deepEqual(body, { ok: true });
  assert.equal(calls[0].url, 'https://api.example/receipts/');
  assert.equal(calls[0].init.credentials, 'same-origin');
  assert.equal(calls[0].init.headers.get('X-CSRFToken'), 'tok');
  assert.equal(calls[0].init.headers.get('Content-Type'), 'application/json');
  assert.equal(calls[0].init.body, '{"memo":"x"}');
});

test('fetch keeps its window receiver', async () => {
  let receiver;
  const fetchImpl = function fetchImpl() {
    receiver = this;
    return new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } });
  };
  const client = new DataClient({ fetchImpl });
  assert.equal(await client.get('/health'), 'ok');
  assert.equal(receiver, globalThis);
});

test('GET does not send a CSRF header', async () => {
  let headers;
  const fetchImpl = async (url, init) => {
    headers = init.headers;
    return new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } });
  };
  const client = new DataClient({ fetchImpl, csrfToken: () => 'tok' });
  assert.equal(await client.get('/health'), 'ok');
  assert.equal(headers.get('X-CSRFToken'), null);
});

test('403 and 404 become the Django exceptions', async () => {
  const fetchImpl = async (url) => new Response('', { status: url.endsWith('missing') ? 404 : 403 });
  const client = new DataClient({ fetchImpl });
  await assert.rejects(client.get('/missing'), Http404);
  await assert.rejects(client.get('/secret'), PermissionDenied);
});

test('MemoryData clones reads and refuses writes', async () => {
  const data = new MemoryData({ '/api/receipts/': [{ id: 1 }] });
  const rows = await data.get('/api/receipts/');
  rows.push({ id: 2 });
  assert.equal((await data.get('/api/receipts/')).length, 1);
  await assert.rejects(data.post('/api/receipts/', {}), /writes to the server/);
  await assert.rejects(data.get('/nope'), Http404);
});
