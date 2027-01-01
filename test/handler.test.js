import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { path } from '../storeys/conf/urls.js';
import { Handler } from '../storeys/core/handler.js';
import { HttpRequest, HttpResponse } from '../storeys/http.js';
import { Storeys } from '../storeys/index.js';
import { TemplateEngine } from '../storeys/template/engine.js';
import settings from '../example/settings.js';

function engineFor(root = import.meta.url) {
  return new TemplateEngine({
    apps: settings.INSTALLED_APPS,
    appRoot: new URL('../example/', root).pathname,
    staticUrl: settings.STATIC_URL,
    readSource: (file) => readFileSync(file, 'utf8'),
    csrfToken: () => 'tok123',
  });
}

async function project(user) {
  return new Handler(
    { ...settings, fetchUser: async () => user },
    engineFor(),
  ).start();
}

const get = (handler, path) => handler.handle(new HttpRequest({ path }));

test('home renders through the base template with url() and static()', async () => {
  const res = await get(await project(null), '/');
  assert.equal(res.status, 200);
  assert.match(res.content, /<h1>Welcome<\/h1>/);
  assert.match(res.content, /href="\/static\/app\/app.css"/);
  assert.match(res.content, /href="\/receipts\/"/);
  assert.match(res.content, /href="\/">Home/);
});

test('included app, typed kwargs, reverse inside templates', async () => {
  const handler = await project(null);
  const list = await get(handler, '/receipts/');
  assert.equal(list.target, '#main');
  assert.match(list.content, /href="\/receipts\/1\/">Coffee/);
  assert.match(list.content, /href="\/receipts\/by-month\/2026-11\/"/);
  const month = await get(handler, '/receipts/by-month/2026-10/');
  assert.match(month.content, /Paper/);
  assert.doesNotMatch(month.content, /Coffee/);
});

test('loginRequired redirects anonymous users and renders for signed-in ones', async () => {
  const anon = await get(await project(null), '/receipts/1/');
  assert.equal(anon.status, 302);
  assert.equal(anon.location, '/accounts/login/?next=%2Freceipts%2F1%2F');
  const ok = await get(await project({ isAuthenticated: true }), '/receipts/1/');
  assert.equal(ok.status, 200);
  assert.match(ok.content, /<h1>Coffee<\/h1>/);
  assert.match(ok.content, /name="csrfmiddlewaretoken" value="tok123"/);
});

test('404 for no match and for Http404 in a view; 405 for an unhandled method', async () => {
  const handler = await project({ isAuthenticated: true });
  const missing = await get(handler, '/nope/');
  assert.equal(missing.status, 404);
  assert.equal(missing.unresolved, true);
  const gone = await get(handler, '/receipts/99/');
  assert.equal(gone.status, 404);
  assert.equal(gone.unresolved, false);
  const posted = await handler.handle(new HttpRequest({ method: 'POST', path: '/receipts/' }));
  assert.equal(posted.status, 405);
  assert.match(posted.headers.get('Allow'), /GET/);
});

test('APPEND_SLASH redirects GET and leaves POST as a miss', async () => {
  const handler = await project(null);
  const slashed = await handler.handle(new HttpRequest({ path: '/receipts', query: 'q=1' }));
  assert.equal(slashed.status, 301);
  assert.equal(slashed.location, '/receipts/?q=1');
  const posted = await handler.handle(new HttpRequest({ method: 'POST', path: '/receipts' }));
  assert.equal(posted.status, 404);
  assert.equal(posted.unresolved, true);
});

test('middleware runs outermost first', async () => {
  const seen = [];
  const layer = (label) => (getResponse) => async (request) => {
    seen.push(`in ${label}`);
    const response = await getResponse(request);
    seen.push(`out ${label}`);
    return response;
  };
  const handler = await new Handler({
    ROOT_URLCONF: [path('x/', () => new HttpResponse('ok'), 'x')],
    MIDDLEWARE: [layer('a'), layer('b')],
    APPEND_SLASH: false,
  }).start();
  const response = await handler.handle(new HttpRequest({ path: '/x/' }));
  assert.equal(response.content, 'ok');
  assert.deepEqual(seen, ['in a', 'in b', 'out b', 'out a']);
});

test('Storeys wires settings, templates, and reverse', async () => {
  const app = await new Storeys(settings, {
    appRoot: new URL('../example/', import.meta.url).pathname,
    readSource: (file) => readFileSync(file, 'utf8'),
    csrfToken: () => 'tok123',
  }).start();
  const response = await app.handle(new HttpRequest({ path: '/' }));
  assert.equal(response.status, 200);
  assert.match(response.content, /Welcome/);
  assert.equal(app.reverse('receipts:list'), '/receipts/');
  assert.equal(app.reverseHash('note', { pk: 1 }), '#note/1/');
});

test('hash conf renders a fragment and leaves an unknown hash alone', async () => {
  const handler = await project({ isAuthenticated: true });
  const note = await handler.handleHash(new HttpRequest({ path: '/receipts/1/', hash: '#note/1/' }));
  assert.equal(note.status, 200);
  assert.equal(note.target, '#note');
  assert.match(note.content, /Note for Coffee/);
  assert.equal(await handler.handleHash(new HttpRequest({ path: '/receipts/1/', hash: '#missing' })), null);
  assert.equal(await handler.handleHash(new HttpRequest({ path: '/receipts/1/' })), null);
  const html = await new Promise((ok, no) => {
    handler.engine.env.renderString("{{ hashurl('note', pk=1) }}", {}, (err, out) => (err ? no(err) : ok(out)));
  });
  assert.equal(html, '#note/1/');
  const page = await get(handler, '/receipts/1/');
  assert.equal(page.status, 200);
  assert.match(page.content, /href="#note\/1\/"/);
});
