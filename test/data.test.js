import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DataClient, MemoryData, NetworkError, RequestError } from '../storeys/data/client.js';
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

test('request construction fails before fetch', async () => {
  const calls = [];
  const client = new DataClient({
    fetchImpl: async () => {
      calls.push('fetch');
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  const circular = {};
  circular.self = circular;
  const getter = {};
  Object.defineProperty(getter, 'memo', {
    enumerable: true,
    get() { throw new TypeError('getter'); },
  });
  const bodies = [
    { n: 1n },
    circular,
    getter,
    { toJSON() { throw new TypeError('toJSON'); } },
  ];
  for (const body of bodies) {
    await assert.rejects(client.post('/x', body), (err) => err instanceof RequestError && err.cause instanceof TypeError);
  }
  await assert.rejects(client.post('http://[', { memo: 'x' }), RequestError);
  await assert.rejects(
    client.request('/x', { method: 'POST', body: { memo: 'x' }, headers: { 'X-Bad': 'a\nb' } }),
    RequestError,
  );
  assert.equal(calls.length, 0);
});

test('fetch failure, abort, and timeout are classified apart from HTTP errors', async () => {
  const down = new DataClient({
    fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
  });
  await assert.rejects(down.get('/x'), (err) => err instanceof NetworkError && err.cause instanceof TypeError);

  const fetchImpl = (url, init) => new Promise((resolve, reject) => {
    const fail = () => {
      const reason = init.signal?.reason;
      const err = new Error(reason?.message || 'aborted');
      err.name = reason?.name || 'AbortError';
      reject(err);
    };
    if (init.signal?.aborted) fail();
    else init.signal?.addEventListener('abort', fail, { once: true });
  });
  const client = new DataClient({ fetchImpl });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    client.request('/x', { method: 'POST', body: { a: 1 }, signal: controller.signal }),
    (err) => err.name === 'AbortError',
  );
  const timeout = new AbortController();
  const timeoutError = new Error('The operation was aborted due to timeout');
  timeoutError.name = 'TimeoutError';
  setTimeout(() => timeout.abort(timeoutError), 10);
  await assert.rejects(
    client.get('/slow', { signal: timeout.signal }),
    (err) => err.name === 'TimeoutError',
  );

  for (const status of [400, 401, 403, 404, 409, 422, 500, 503]) {
    const http = new DataClient({
      fetchImpl: async () => new Response('', { status }),
    });
    const err = await http.post('/x', { a: 1 }).catch((error) => error);
    const code = err instanceof Http404 ? 404 : err instanceof PermissionDenied ? 403 : err.status;
    assert.equal(code, status);
    assert.equal(err instanceof NetworkError, false);
    assert.equal(err instanceof RequestError, false);
  }
});

test('MemoryData clones reads and refuses writes', async () => {
  const data = new MemoryData({ '/api/receipts/': [{ id: 1 }] });
  const rows = await data.get('/api/receipts/');
  rows.push({ id: 2 });
  assert.equal((await data.get('/api/receipts/')).length, 1);
  await assert.rejects(data.post('/api/receipts/', {}), /writes to the server/);
  await assert.rejects(data.get('/nope'), Http404);
});
