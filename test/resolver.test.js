// Ported from django-storeys' 2016 QUnit resolve/reverse cases, plus path()
// converters and namespaces. Where the 2016 resolver disagreed with Django
// (positional groups came back as sparse index keys), these expect Django.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { include, path, re_path } from '../storeys/conf/urls.js';
import { NoReverseMatch, Resolver, Resolver404 } from '../storeys/core/resolver.js';

const EMAIL = String.raw`(([^<>()\[\]\\.,;:\s@"]+(\.[^<>()\[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))`;
const view = (label) => ({ label, dispatch() {} });

const additional = [
  re_path(String.raw`^test_success_6/(?P<email>` + EMAIL + String.raw`)/phone-(?P<phone>(\d{3})-(\d{3})-(\d{4}))/$`, view('six'), 'six'),
  re_path('^test_success/$', view('nested'), 'receipts'),
];

const root = [
  re_path('^test_success/', include(async () => ({ default: additional }))),
  re_path('^tests/$', view('tests'), 'tests'),
  re_path('^test_success_1/(?P<numeric>[0-9]+)/$', view('one'), 'receipts'),
  re_path(String.raw`^test_success_2/(?P<word>\w+)$`, view('two'), 'receipts'),
  re_path(`^test_success_3/from-(?P<email_from>${EMAIL})/to-(?P<email_to>${EMAIL})/$`, view('three'), 'receipts'),
  re_path(`^test_success_4/(${EMAIL})/$`, view('four'), 'four'),
  re_path(String.raw`^test_success_5/phone-((\d{3})-(\d{3})-(\d{4}))/$`, view('five'), 'five'),
  path('txns/<int:pk>/edit/', view('edit'), 'txn-edit'),
  path('c/<slug:company>/', include([path('accounts/<int:pk>/', view('register'), 'register')], 'books')),
];

const resolver = await new Resolver(root).load();

test('simple path, no args', async () => {
  const match = await resolver.resolve('/tests/');
  assert.deepEqual(match.kwargs, {});
  assert.equal(match.view.label, 'tests');
});

test('named groups become kwargs (Python (?P<name>) syntax)', async () => {
  assert.deepEqual((await resolver.resolve('test_success_1/1234567890/')).kwargs, { numeric: '1234567890' });
  assert.deepEqual((await resolver.resolve('test_success_2/asdsaasd_1234567890')).kwargs, { word: 'asdsaasd_1234567890' });
  assert.deepEqual((await resolver.resolve('test_success_3/from-a@gmail.com/to-b@gmail.com/')).kwargs, {
    email_from: 'a@gmail.com',
    email_to: 'b@gmail.com',
  });
});

test('positional groups become args when there are no named groups', async () => {
  const match = await resolver.resolve('test_success_5/phone-111-222-3333/');
  assert.deepEqual(match.args, ['111-222-3333', '111', '222', '3333']);
  assert.equal((await resolver.resolve('test_success_4/test@gmail.com/')).args[0], 'test@gmail.com');
});

test('include() passes the remainder on and merges kwargs', async () => {
  const match = await resolver.resolve('test_success/test_success_6/test@gmail.com/phone-111-222-3333/');
  assert.equal(match.view.label, 'six');
  assert.deepEqual(match.kwargs, { email: 'test@gmail.com', phone: '111-222-3333' });
  const nested = await resolver.resolve('/c/acme/accounts/7/');
  assert.deepEqual(
    [nested.view.label, nested.kwargs, nested.namespaces],
    ['register', { company: 'acme', pk: 7 }, ['books']],
  );
});

test('path() converters type the kwargs and anchor the end', async () => {
  assert.deepEqual((await resolver.resolve('/txns/42/edit/')).kwargs, { pk: 42 });
  await assert.rejects(resolver.resolve('/txns/42/edit/extra'), Resolver404);
  await assert.rejects(resolver.resolve('/txns/abc/edit/'), Resolver404);
});

test('reverse: path(), re_path() named groups, includes and namespaces', () => {
  assert.equal(resolver.reverse('txn-edit', { pk: 42 }), '/txns/42/edit/');
  assert.equal(resolver.reverse('receipts', { numeric: 123 }), '/test_success_1/123/');
  assert.equal(resolver.reverse('receipts', { word: 'abc_1' }), '/test_success_2/abc_1');
  assert.equal(resolver.reverse('receipts', {}), '/test_success/test_success/');
  assert.equal(resolver.reverse('books:register', { company: 'acme', pk: 7 }), '/c/acme/accounts/7/');
  assert.equal(
    resolver.reverse('receipts', { email_from: 'a@gmail.com', email_to: 'b@gmail.com' }),
    '/test_success_3/from-a@gmail.com/to-b@gmail.com/',
  );
});

test('reverse refuses values that do not match the group, and unknown names', () => {
  assert.throws(() => resolver.reverse('txn-edit', { pk: 'x/../y' }), NoReverseMatch);
  assert.throws(() => resolver.reverse('receipts', { numeric: 'abc' }), NoReverseMatch);
  assert.throws(() => resolver.reverse('nope'), NoReverseMatch);
});

test('appName is the namespace when include() omits one', async () => {
  const child = { appName: 'books', default: [path('x/', view('x'), 'page')] };
  const names = await new Resolver([path('b/', include(async () => child))]).load();
  assert.equal(names.reverse('books:page'), '/b/x/');
  const match = await names.resolve('/b/x/');
  assert.deepEqual(match.namespaces, ['books']);
  assert.equal(match.urlName, 'books:page');
});

test('include() rejects a module path string', () => {
  assert.throws(() => include('receipts/urls'), TypeError);
});
