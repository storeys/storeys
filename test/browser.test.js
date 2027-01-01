import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { Browser } from '../storeys/browser.js';

const RealFormData = globalThis.FormData;

describe('clicks and submits the browser should keep', { concurrency: false }, () => {
  before(() => {
    globalThis.FormData = class extends RealFormData {
      constructor(form) {
        super();
        for (const control of form?.controls || []) {
          if (control?.name) this.append(String(control.name), control.value ?? '');
        }
      }
    };
  });

  after(() => {
    globalThis.FormData = RealFormData;
  });

  test('a same-origin form and link are handled, including target _self', () => {
    const page = createPage();
    const link = element('a', { href: '/receipts/1/?x=1', target: '_self' });
    const clicked = click(nest(link, element('span')));
    page.dispatch('click', clicked);
    assertHandled(clicked, page.seen, { method: 'GET', path: '/receipts/1/', query: 'x=1', post: '' });

    const searching = createPage();
    const form = element('form', { action: '/search/', method: 'get', target: '_SELF' });
    form.controls = [{ name: 'q', value: 'latte' }];
    const submitted = submit(form);
    searching.dispatch('submit', submitted);
    assertHandled(submitted, searching.seen, { method: 'GET', path: '/search/', query: 'q=latte', post: '' });

    const saving = createPage();
    const post = element('form', { action: '/search/?next=1', method: 'post' });
    post.controls = [{ name: 'q', value: 'latte' }];
    const posted = submit(post);
    saving.dispatch('submit', posted);
    assertHandled(posted, saving.seen, { method: 'POST', path: '/search/', query: 'next=1', post: 'q=latte' });
  });

  test('a cross-origin or non-http action stays native', () => {
    for (const action of [
      'https://evil.example/take',
      'http://app.test/receipts/',
      '//evil.example/take',
      'mailto:ada@example.com',
      'javascript:alert(1)',
      'data:text/html,hi',
    ]) {
      const page = createPage();
      const form = element('form', { action, method: 'post' });
      const event = submit(form);
      page.dispatch('submit', event);
      assertNative(event, page.seen, action);
    }
  });

  test('a form target outside this page stays native', () => {
    for (const target of ['_blank', '_parent', '_top', 'preview']) {
      const page = createPage();
      const form = element('form', { action: '/search/', method: 'post', target });
      const event = submit(form);
      page.dispatch('submit', event);
      assertNative(event, page.seen, target);
    }
  });

  test('the submitter formaction, formmethod, and formtarget decide the submission', () => {
    const overridden = createPage();
    const local = element('form', { action: '/local/', method: 'get' });
    const remoteButton = element('button', { formaction: 'https://evil.example/take', formmethod: 'post' });
    const remote = submit(local, { submitter: remoteButton });
    overridden.dispatch('submit', remote);
    assertNative(remote, overridden.seen, 'formaction cross-origin');

    const protocol = createPage();
    const protocolForm = element('form', { action: '/local/', method: 'post' });
    const protocolButton = element('button', { formaction: '//evil.example/take' });
    const protocolEvent = submit(protocolForm, { submitter: protocolButton });
    protocol.dispatch('submit', protocolEvent);
    assertNative(protocolEvent, protocol.seen, 'formaction protocol-relative');

    const rescued = createPage();
    const foreign = element('form', { action: 'https://evil.example/take', method: 'post' });
    const localButton = element('button', { formaction: '/saved/' });
    const localEvent = submit(foreign, { submitter: localButton });
    rescued.dispatch('submit', localEvent);
    assertHandled(localEvent, rescued.seen, { method: 'POST', path: '/saved/', query: '', post: '' }, 'formaction same-origin');

    const relative = createPage();
    const baseForm = element('form', { action: 'https://evil.example/take', method: 'get' });
    const relativeButton = element('button', { formaction: 'save/', formmethod: 'post' });
    const relativeEvent = submit(baseForm, { submitter: relativeButton });
    relative.dispatch('submit', relativeEvent);
    assertHandled(relativeEvent, relative.seen, { method: 'POST', path: '/receipts/save/', query: '', post: '' }, 'formaction resolved');

    const blank = createPage();
    const blankForm = element('form', { action: '/search/', method: 'post' });
    const blankButton = element('button', { formtarget: '_blank' });
    const blankEvent = submit(blankForm, { submitter: blankButton });
    blank.dispatch('submit', blankEvent);
    assertNative(blankEvent, blank.seen, 'formtarget _blank');

    const dialog = createPage();
    const dialogForm = element('form', { action: '/search/', method: 'post' });
    const dialogButton = element('button', { formmethod: 'dialog' });
    const dialogEvent = submit(dialogForm, { submitter: dialogButton });
    dialog.dispatch('submit', dialogEvent);
    assertNative(dialogEvent, dialog.seen, 'formmethod dialog');
  });

  test('dialog and other methods stay native', () => {
    for (const method of ['dialog', 'put', 'patch', 'delete']) {
      const page = createPage();
      const form = element('form', { action: '/search/', method });
      const event = submit(form);
      page.dispatch('submit', event);
      assertNative(event, page.seen, method);
    }
  });

  test('a cross-origin, targeted, download, or modified link stays native', () => {
    for (const href of [
      'https://evil.example/out',
      'http://app.test/receipts/1/',
      '//cdn.example/app.js',
      'mailto:ada@example.com',
      'javascript:alert(1)',
      'data:text/html,hi',
    ]) {
      const page = createPage();
      const event = click(element('a', { href }));
      page.dispatch('click', event);
      assertNative(event, page.seen, href);
    }
    for (const target of ['_blank', '_parent', '_top', 'preview']) {
      const page = createPage();
      const event = click(element('a', { href: '/receipts/1/', target }));
      page.dispatch('click', event);
      assertNative(event, page.seen, target);
    }
    const download = createPage();
    const downloadEvent = click(element('a', { href: '/receipts/1/', download: '' }));
    download.dispatch('click', downloadEvent);
    assertNative(downloadEvent, download.seen, 'download');

    for (const extra of [
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
      { button: 2 },
    ]) {
      const page = createPage();
      const event = click(element('a', { href: '/receipts/1/' }), extra);
      page.dispatch('click', event);
      assertNative(event, page.seen, JSON.stringify(extra));
    }

    const hash = createPage();
    const hashEvent = click(element('a', { href: '#section' }));
    hash.dispatch('click', hashEvent);
    assertNative(hashEvent, hash.seen, 'in-page hash');
  });

  test('data-server and an already cancelled event stay with the browser', () => {
    const marked = createPage();
    const markedEvent = submit(element('form', { action: '/search/', method: 'post', 'data-server': '' }));
    marked.dispatch('submit', markedEvent);
    assertNative(markedEvent, marked.seen, 'form data-server');

    const button = createPage();
    const buttonEvent = submit(element('form', { action: '/search/', method: 'post' }), {
      submitter: element('button', { 'data-server': '' }),
    });
    button.dispatch('submit', buttonEvent);
    assertNative(buttonEvent, button.seen, 'submitter data-server');

    const link = createPage();
    const linkEvent = click(element('a', { href: '/receipts/1/', 'data-server': '' }));
    link.dispatch('click', linkEvent);
    assertNative(linkEvent, link.seen, 'link data-server');

    const cancelledForm = createPage();
    const cancelledSubmit = submit(element('form', { action: '/search/', method: 'post' }), { defaultPrevented: true });
    cancelledForm.dispatch('submit', cancelledSubmit);
    assert.deepEqual(cancelledForm.seen, [], 'cancelled submit');

    const cancelledLink = createPage();
    const cancelledClick = click(element('a', { href: '/receipts/1/' }), { defaultPrevented: true });
    cancelledLink.dispatch('click', cancelledClick);
    assert.deepEqual(cancelledLink.seen, [], 'cancelled click');
  });

  test('the clicked submitter is included, and its overrides are honored', () => {
    const fields = [{ name: 'memo', value: 'latte' }];

    const named = createPage();
    const namedForm = element('form', { action: '/receipts/', method: 'post' });
    namedForm.controls = fields;
    named.dispatch('submit', submit(namedForm, { submitter: element('button', { name: 'action', value: 'save' }) }));
    assert.equal(named.seen[0].kind, 'urlencoded');
    assert.equal(named.seen[0].post, 'memo=latte&action=save');

    const input = createPage();
    const inputForm = element('form', { action: '/receipts/', method: 'post' });
    inputForm.controls = fields;
    input.dispatch('submit', submit(inputForm, { submitter: element('input', { type: 'submit', name: 'go', value: 'Send' }) }));
    assert.equal(input.seen[0].post, 'memo=latte&go=Send');

    const image = createPage();
    const imageForm = element('form', { action: '/receipts/', method: 'get' });
    imageForm.controls = fields;
    const spot = element('input', { type: 'image', name: 'spot' });
    spot.x = 3;
    spot.y = 4;
    image.dispatch('submit', submit(imageForm, { submitter: spot }));
    assert.equal(image.seen[0].method, 'GET');
    assert.equal(image.seen[0].query, 'memo=latte&spot.x=3&spot.y=4');

    const unnamed = createPage();
    const unnamedForm = element('form', { action: '/receipts/', method: 'post' });
    unnamedForm.controls = fields;
    unnamed.dispatch('submit', submit(unnamedForm, { submitter: element('button', { value: 'Save' }) }));
    assert.equal(unnamed.seen[0].post, 'memo=latte');

    const many = createPage();
    const manyForm = element('form', { action: '/receipts/', method: 'post' });
    manyForm.controls = fields;
    const save = element('button', { name: 'action', value: 'save' });
    const remove = element('button', { name: 'action', value: 'delete' });
    many.dispatch('submit', submit(manyForm, { submitter: save }));
    assert.equal(many.seen[0].post, 'memo=latte&action=save');
    assert.equal(many.seen[0].post.includes('delete'), false);
    assert.ok(remove);

    const getting = createPage();
    const getForm = element('form', { action: '/search/', method: 'get' });
    getForm.controls = fields;
    getting.dispatch('submit', submit(getForm, { submitter: element('button', { name: 'action', value: 'save' }) }));
    assert.equal(getting.seen[0].query, 'memo=latte&action=save');
    assert.equal(getting.seen[0].post, '');

    const requested = createPage();
    const requestedForm = element('form', { action: '/receipts/', method: 'post' });
    requestedForm.controls = fields;
    requested.dispatch('submit', submit(requestedForm, {
      submitter: element('button', { name: 'action', value: 'save' }),
    }));
    assert.equal(requested.seen[0].post, 'memo=latte&action=save');

    const entered = createPage();
    const enteredForm = element('form', { action: '/receipts/', method: 'post' });
    enteredForm.controls = fields;
    entered.dispatch('submit', submit(enteredForm));
    assert.equal(entered.seen[0].post, 'memo=latte');

    const typed = createPage();
    const typedForm = element('form', { action: '/receipts/', method: 'post', enctype: 'multipart/form-data' });
    typedForm.controls = fields;
    typed.dispatch('submit', submit(typedForm, {
      submitter: element('button', { name: 'action', value: 'save', formenctype: 'application/x-www-form-urlencoded' }),
    }));
    assert.equal(typed.seen[0].kind, 'urlencoded');
    assert.equal(typed.seen[0].post, 'memo=latte&action=save');

    const parts = createPage();
    const partsForm = element('form', { action: '/receipts/', method: 'post' });
    partsForm.controls = fields;
    parts.dispatch('submit', submit(partsForm, {
      submitter: element('button', { name: 'action', value: 'save', formenctype: 'multipart/form-data' }),
    }));
    assert.equal(parts.seen[0].kind, 'multipart');
    assert.equal(parts.seen[0].post, 'memo=latte&action=save');

    const plain = createPage();
    const plainForm = element('form', { action: '/receipts/', method: 'post' });
    plainForm.controls = fields;
    plain.dispatch('submit', submit(plainForm, {
      submitter: element('button', { name: 'action', value: 'save', formenctype: 'text/plain' }),
    }));
    assert.match(decodeURIComponent(plain.seen[0].post), /memo=latte\r\naction=save/);

    const overridden = createPage();
    const overriddenForm = element('form', { action: 'https://evil.example/take', method: 'get' });
    overriddenForm.controls = fields;
    overridden.dispatch('submit', submit(overriddenForm, {
      submitter: element('button', { name: 'action', value: 'save', formaction: '/saved/', formmethod: 'post' }),
    }));
    assert.equal(overridden.seen[0].method, 'POST');
    assert.equal(overridden.seen[0].path, '/saved/');
    assert.equal(overridden.seen[0].post, 'memo=latte&action=save');

    const blank = createPage();
    const blankForm = element('form', { action: '/receipts/', method: 'post' });
    const blankEvent = submit(blankForm, {
      submitter: element('button', { name: 'action', value: 'save', formtarget: '_blank' }),
    });
    blank.dispatch('submit', blankEvent);
    assertNative(blankEvent, blank.seen, 'formtarget');

    const remote = createPage();
    const remoteForm = element('form', { action: '/receipts/', method: 'post' });
    const remoteEvent = submit(remoteForm, {
      submitter: element('button', { name: 'action', value: 'save', formaction: 'https://evil.example/take' }),
    });
    remote.dispatch('submit', remoteEvent);
    assertNative(remoteEvent, remote.seen, 'formaction cross-origin');
  });

  test('GET puts every successful control in the query, and POST keeps the enctype', () => {
    const file = new File(['hi'], 'note.txt', { type: 'text/plain' });
    for (const [enctype, where] of [
      [null, 'form'],
      ['application/x-www-form-urlencoded', 'form'],
      ['multipart/form-data', 'form'],
      ['text/plain', 'form'],
      ['multipart/form-data', 'submitter'],
      ['text/plain', 'submitter'],
      ['application/x-www-form-urlencoded', 'submitter'],
    ]) {
      const page = createPage();
      const attrs = { action: '/search/?old=1#section', method: 'get' };
      if (where === 'form' && enctype) attrs.enctype = enctype;
      const form = element('form', attrs);
      form.controls = [
        { name: 'memo', value: 'latte' },
        { name: 'upload', value: file },
      ];
      const buttonAttrs = { name: 'action', value: 'save' };
      if (where === 'submitter' && enctype) buttonAttrs.formenctype = enctype;
      page.dispatch('submit', submit(form, { submitter: element('button', buttonAttrs) }));
      assert.equal(page.seen[0].method, 'GET', enctype);
      assert.equal(page.seen[0].path, '/search/', enctype);
      assert.equal(page.seen[0].query, 'memo=latte&upload=note.txt&action=save', `${where} ${enctype}`);
      assert.equal(page.seen[0].query.includes('old'), false, enctype);
      assert.equal(page.seen[0].query.includes('section'), false, enctype);
      assert.equal(page.seen[0].post, '', enctype);
    }

    const image = createPage();
    const imageForm = element('form', { action: '/search/?old=1#note', method: 'get', enctype: 'multipart/form-data' });
    imageForm.controls = [{ name: 'memo', value: 'latte' }];
    const spot = element('input', { type: 'image', name: 'spot' });
    spot.x = 8;
    spot.y = 2;
    image.dispatch('submit', submit(imageForm, { submitter: spot }));
    assert.equal(image.seen[0].query, 'memo=latte&spot.x=8&spot.y=2');

    const posted = createPage();
    const postForm = element('form', { action: '/search/?old=1#section', method: 'post' });
    postForm.controls = [
      { name: 'memo', value: 'latte' },
      { name: 'upload', value: file },
    ];
    posted.dispatch('submit', submit(postForm, { submitter: element('button', { name: 'action', value: 'save' }) }));
    assert.equal(posted.seen[0].kind, 'urlencoded');
    assert.equal(posted.seen[0].query, 'old=1');
    assert.equal(posted.seen[0].post, 'memo=latte&upload=note.txt&action=save');
    assert.equal(posted.seen[0].post.includes('section'), false);

    const parts = createPage();
    const partsForm = element('form', { action: '/search/?old=1#section', method: 'post' });
    partsForm.controls = [{ name: 'memo', value: 'latte' }, { name: 'upload', value: file }];
    parts.dispatch('submit', submit(partsForm, {
      submitter: element('button', { name: 'action', value: 'save', formenctype: 'multipart/form-data' }),
    }));
    assert.equal(parts.seen[0].kind, 'multipart');
    assert.equal(parts.seen[0].query, 'old=1');
    assert.match(parts.seen[0].post, /memo=latte/);
    assert.match(parts.seen[0].post, /action=save/);
    assert.match(parts.seen[0].post, /upload=/);

    const plain = createPage();
    const plainForm = element('form', { action: '/search/?old=1#section', method: 'post', enctype: 'multipart/form-data' });
    plainForm.controls = [{ name: 'memo', value: 'latte' }, { name: 'upload', value: file }];
    plain.dispatch('submit', submit(plainForm, {
      submitter: element('button', { name: 'action', value: 'save', formenctype: 'text/plain' }),
    }));
    assert.match(decodeURIComponent(plain.seen[0].post), /memo=latte\r\nupload=note.txt\r\naction=save/);
  });
});

function createPage(options = {}) {
  const seen = [];
  const assigned = [];
  const historyUrls = [];
  const listeners = new Map();
  const location = {
    href: 'https://app.test/receipts/',
    origin: 'https://app.test',
    pathname: '/receipts/',
    search: '',
    hash: '',
    assign(url) { assigned.push(String(url)); },
  };
  const history = {
    pushState(_state, _title, url) {
      historyUrls.push(String(url));
      const next = new URL(url, location.href);
      location.href = next.href;
      location.pathname = next.pathname;
      location.search = next.search;
      location.hash = next.hash;
    },
    replaceState(...args) { this.pushState(...args); },
  };
  const root = {
    nodeType: 9,
    baseURI: location.href,
    defaultView: null,
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    querySelector() { return null; },
    body: { replaceWith() {}, childNodes: [] },
  };
  root.defaultView = {
    location,
    history,
    document: root,
    addEventListener(type, fn) { root.addEventListener(type, fn); },
  };
  const handler = {
    hashResolver: options.hashResolver || null,
    handle(request) {
      const row = {
        method: request.method,
        path: request.path,
        query: request.GET.toString(),
        post: _posted(request.POST),
        kind: _bodyKind(request.POST),
      };
      seen.push(row);
      if (options.handle) return options.handle(request, row);
      return { status: 204, headers: new Headers(), target: null, unresolved: false };
    },
    handleHash(request) {
      if (options.handleHash) return options.handleHash(request);
      return null;
    },
  };
  const browserOptions = { root };
  if (options.maxRedirects != null) browserOptions.maxRedirects = options.maxRedirects;
  const browser = new Browser(handler, browserOptions).listen();
  return {
    seen,
    assigned,
    historyUrls,
    browser,
    dispatch(type, event) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
  };
}

function _bodyKind(body) {
  if (typeof FormData !== 'undefined' && body instanceof FormData) return 'multipart';
  if (body instanceof URLSearchParams) return 'urlencoded';
  return typeof body;
}

function _posted(body) {
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    return [...body.entries()].map(([key, value]) => `${key}=${value}`).join('&');
  }
  if (body instanceof URLSearchParams) return body.toString();
  return body == null ? '' : String(body);
}

function redirectTo(location, status = 302) {
  return { status, headers: new Headers({ Location: location }), target: null, unresolved: false, content: '' };
}

function empty() {
  return { status: 204, headers: new Headers(), target: null, unresolved: false };
}

function element(tag, attrs = {}) {
  return {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    attrs: { ...attrs },
    parentElement: null,
    controls: [],
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? String(this.attrs[name]) : null;
    },
    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name);
    },
    closest(selector) {
      let current = this;
      while (current) {
        if (selector === 'a[href]' && current.tagName === 'A' && current.hasAttribute('href')) return current;
        current = current.parentElement;
      }
      return null;
    },
  };
}

function nest(parent, child) {
  child.parentElement = parent;
  return child;
}

function click(target, extra = {}) {
  return {
    target,
    defaultPrevented: !!extra.defaultPrevented,
    metaKey: !!extra.metaKey,
    ctrlKey: !!extra.ctrlKey,
    shiftKey: !!extra.shiftKey,
    altKey: !!extra.altKey,
    button: extra.button ?? 0,
    preventDefault() { this.defaultPrevented = true; },
  };
}

function submit(form, extra = {}) {
  return {
    target: form,
    submitter: extra.submitter || null,
    defaultPrevented: !!extra.defaultPrevented,
    preventDefault() { this.defaultPrevented = true; },
  };
}

function assertNative(event, seen, label) {
  assert.equal(event.defaultPrevented, false, label);
  assert.deepEqual(seen, [], label);
}

test('redirects stay local only while the Location is same-origin http(s)', async () => {
  const local = createPage({
    handle(request) {
      if (request.path === '/start/') return redirectTo('/mid/');
      if (request.path === '/mid/') return empty();
      return empty();
    },
  });
  await local.browser.go('/start/', { method: 'POST', body: 'a=1' });
  assert.deepEqual(local.seen.map((row) => `${row.method} ${row.path}`), ['POST /start/', 'GET /mid/']);
  assert.deepEqual(local.assigned, []);

  const absolute = createPage({
    handle(request) {
      if (request.path === '/start/') return redirectTo('https://app.test/next/');
      return empty();
    },
  });
  await absolute.browser.go('/start/');
  assert.deepEqual(absolute.seen.map((row) => row.path), ['/start/', '/next/']);
  assert.deepEqual(absolute.assigned, []);

  const relative = createPage({
    handle(request) {
      if (request.path === '/a/b/') return redirectTo('c');
      return empty();
    },
  });
  await relative.browser.go('/a/b/');
  assert.deepEqual(relative.seen.map((row) => row.path), ['/a/b/', '/a/b/c']);

  const kept = createPage({
    handle(request) {
      if (request.path === '/start/') return redirectTo('/next/', 307);
      return empty();
    },
  });
  await kept.browser.go('/start/', { method: 'POST', body: 'a=1' });
  assert.deepEqual(kept.seen.map((row) => `${row.method} ${row.path}`), ['POST /start/', 'POST /next/']);

  for (const location of [
    'https://evil.example/out',
    'http://app.test/next/',
    '//evil.example/out',
    'mailto:ada@example.com',
    'javascript:alert(1)',
    'data:text/html,hi',
  ]) {
    const page = createPage({
      handle() { return redirectTo(location); },
    });
    await page.browser.go('/start/');
    assert.deepEqual(page.seen.map((row) => row.path), ['/start/'], location);
    assert.equal(page.historyUrls.length, 0, location);
    const expected = new URL(location, 'https://app.test/receipts/').href;
    assert.deepEqual(page.assigned, [expected], location);
  }

  const chain = createPage({
    handle(request) {
      if (request.path === '/start/') return redirectTo('/mid/');
      if (request.path === '/mid/') return redirectTo('https://evil.example/bounce');
      if (request.path === '/bounce' || request.path === '/home/') return redirectTo('/home/');
      return empty();
    },
  });
  await chain.browser.go('/start/');
  assert.deepEqual(chain.seen.map((row) => row.path), ['/start/', '/mid/']);
  assert.deepEqual(chain.assigned, ['https://evil.example/bounce']);
  assert.equal(chain.historyUrls.length, 0);

  const direct = createPage();
  await direct.browser.go('https://evil.example/direct');
  await direct.browser.go('//cdn.example/app.js');
  assert.deepEqual(direct.seen, []);
  assert.deepEqual(direct.assigned, ['https://evil.example/direct', 'https://cdn.example/app.js']);

  let hops = 0;
  const loop = createPage({
    maxRedirects: 2,
    handle() {
      hops += 1;
      return redirectTo(`/r/${hops}/`);
    },
  });
  await assert.rejects(loop.browser.go('/r/0/'), /Too many redirects/);

  const notes = [];
  const gained = createPage({
    hashResolver: {
      compiled: true,
      match(hash) {
        if (!String(hash).startsWith('note/')) throw new Error('unknown hash');
      },
    },
    handleHash(request) {
      notes.push(request.hash);
      return { status: 204, headers: new Headers(), target: '#note' };
    },
    handle(request) {
      if (request.path === '/start/') return redirectTo('/receipts/1/#note/1/');
      return empty();
    },
  });
  await gained.browser.go('/start/');
  assert.equal(gained.historyUrls.at(-1), '/receipts/1/#note/1/');
  assert.deepEqual(notes, ['note/1/']);

  const replaced = createPage({
    handle(request) {
      if (request.path === '/start/') return redirectTo('/receipts/1/#note/1/');
      return empty();
    },
  });
  await replaced.browser.go('/start/', { hash: '#old' });
  assert.equal(replaced.historyUrls.at(-1), '/receipts/1/#note/1/');

  const keptHash = createPage({
    handle(request) {
      if (request.path === '/start/') return redirectTo('/receipts/1/');
      return empty();
    },
  });
  await keptHash.browser.go('/start/', { hash: '#keep' });
  assert.equal(keptHash.historyUrls.at(-1), '/receipts/1/#keep');

  const chained = createPage({
    handle(request) {
      if (request.path === '/a/') return redirectTo('/b/#first');
      if (request.path === '/b/') return redirectTo('/c/#second');
      return empty();
    },
  });
  await chained.browser.go('/a/');
  assert.equal(chained.historyUrls.at(-1), '/c/#second');

  const chainedKeep = createPage({
    handle(request) {
      if (request.path === '/a/') return redirectTo('/b/#first');
      if (request.path === '/b/') return redirectTo('/c/');
      return empty();
    },
  });
  await chainedKeep.browser.go('/a/');
  assert.equal(chainedKeep.historyUrls.at(-1), '/c/#first');

  const posted = createPage({
    handle(request) {
      if (request.path === '/save/' && request.method === 'POST') return redirectTo('/receipts/1/#note/1/');
      return empty();
    },
  });
  await posted.browser.go('/save/', { method: 'POST', body: 'a=1' });
  assert.equal(posted.historyUrls.at(-1), '/receipts/1/#note/1/');

  const external = createPage({
    handle() { return redirectTo('https://evil.example/out#frag'); },
  });
  await external.browser.go('/start/', { hash: '#local' });
  assert.deepEqual(external.assigned, ['https://evil.example/out#frag']);
  assert.equal(external.historyUrls.length, 0);
});

test('a hash view redirect keeps the destination fragment', async () => {
  const resolver = {
    compiled: true,
    match(hash) {
      const bare = String(hash).replace(/^#/, '');
      if (bare.startsWith('note/') || bare.startsWith('other/')) return;
      throw new Error('unknown hash');
    },
  };
  const panel = { status: 204, headers: new Headers(), target: '#panel' };

  const withFragment = hashRedirectPage(resolver, '/receipts/2/#note/2/', panel);
  await withFragment.browser._renderHash('#note/1/', { push: true });
  assert.equal(withFragment.historyUrls.at(-1), '/receipts/2/#note/2/');
  assert.deepEqual(withFragment.opened, ['note/1/', 'note/2/']);

  const withoutFragment = hashRedirectPage(resolver, '/receipts/2/', panel);
  await withoutFragment.browser._renderHash('#note/1/', { push: true });
  assert.equal(withoutFragment.historyUrls.at(-1), '/receipts/2/');
  assert.deepEqual(withoutFragment.opened, ['note/1/']);

  const otherHash = hashRedirectPage(resolver, '#other/1/', panel);
  await otherHash.browser._renderHash('#note/1/', { push: true });
  assert.equal(otherHash.historyUrls.at(-1), '/receipts/#other/1/');
  assert.deepEqual(otherHash.opened, ['note/1/', 'other/1/']);

  const fromPage = hashRedirectPage(resolver, null, panel, (request) => {
    if (request.path === '/start/') return redirectTo('/receipts/1/#note/1/');
    return empty();
  });
  await fromPage.browser.go('/start/');
  assert.equal(fromPage.historyUrls.at(-1), '/receipts/1/#note/1/');
  assert.deepEqual(fromPage.opened, ['note/1/']);
});

function hashRedirectPage(resolver, redirect, panel, handle) {
  const opened = [];
  const page = createPage({
    hashResolver: resolver,
    handleHash(request) {
      opened.push(request.hash);
      if (redirect && request.hash === 'note/1/') return redirectTo(redirect);
      return panel;
    },
    handle: handle || (() => empty()),
  });
  page.opened = opened;
  return page;
}

function assertHandled(event, seen, expected, label) {
  assert.equal(event.defaultPrevented, true, label);
  const actual = seen.map(({ kind, ...row }) => row);
  assert.deepEqual(actual, [expected], label);
}
