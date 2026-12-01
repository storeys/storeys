import assert from 'node:assert/strict';
import { test } from 'node:test';

import { navigationFor } from '../storeys/browser.js';
import { HttpResponse, HttpResponseRedirect } from '../storeys/http.js';
import { readCsrfCookie } from '../storeys/contrib/auth.js';

test('301, 302 and 303 are followed as GET', () => {
  const body = new URLSearchParams('a=1');
  for (const status of [301, 302, 303]) {
    const hop = navigationFor(new HttpResponseRedirect('/next/', status), 'POST', body);
    assert.equal(hop.follow, true);
    assert.equal(hop.method, 'GET');
    assert.equal(hop.body, null);
    assert.equal(hop.location, '/next/');
  }
});

test('307 and 308 keep the method and body', () => {
  const body = new URLSearchParams('a=1');
  for (const status of [307, 308]) {
    const hop = navigationFor(new HttpResponseRedirect('/next/', status), 'POST', body);
    assert.equal(hop.follow, true);
    assert.equal(hop.method, 'POST');
    assert.equal(hop.body, body);
  }
});

test('a normal response is rendered', () => {
  const hop = navigationFor(new HttpResponse('ok'), 'POST', 'body');
  assert.equal(hop.follow, false);
});

test('readCsrfCookie reads one named cookie', () => {
  assert.equal(readCsrfCookie('csrftoken', 'a=1; csrftoken=ab%2Fc; b=2'), 'ab/c');
  assert.equal(readCsrfCookie('csrftoken', ''), '');
});
