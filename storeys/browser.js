// The only DOM module. Link clicks and form submits go through the handler,
// back/forward re-dispatches, and the response is swapped into `response.target`
// (or <main>) inside document.startViewTransition() when the browser has it.
// 301/302/303 are followed as GET. 307/308 keep the method and body (the 2016
// code typo'd this and dropped it). A redirect whose Location is cross-origin
// or not http(s) is handed to the browser; only a same-origin hop stays here.
//
// A hash that matches ROOT_HASHCONF is a fragment route: the page stays, and
// the fragment view swaps its own target. A hash that does not match stays an
// in-page anchor. data-target on a path link is the other way to swap a region.
//
// A response with unresolved: true on a GET navigation is handed to the server
// with location.assign. A click or submit is handled here only when the
// resolved URL is same-origin http(s), nothing has marked data-server, the
// browsing-context target is empty or _self, and (for a submit) the method is
// GET or POST. The submitter's formaction, formmethod, formenctype, and
// formtarget win. The clicked submitter's name and value are included.
// Everything else, including a cross-origin action, is left to the browser so
// the real request still happens. The client never treats that as optional security.

import { Fragments } from './fragments.js';
import { collectForm } from './forms.js';
import { HttpRequest } from './http.js';

export class Browser {
  constructor(handler, { root = globalThis.document, defaultTarget = 'main', maxRedirects = 5 } = {}) {
    if (!handler) throw new TypeError('Browser needs a handler');
    if (!root) throw new Error('Browser needs a Document. Pass root when constructing it outside a page.');
    this.handler = handler;
    this.root = root;
    this.defaultTarget = defaultTarget;
    this.maxRedirects = maxRedirects;
    this.listening = false;
    this._path = null;
    this._hash = null;
    this._hashTarget = null;
    this.fragments = null;
  }

  start() {
    this.listen();
    const view = this._view();
    const hash = this._ownsHash(view.location.hash) ? view.location.hash : '';
    return this.go(`${view.location.pathname}${view.location.search}`, { push: false, replace: true, hash });
  }

  listen() {
    if (this.listening) return this;
    this.listening = true;
    this.root.addEventListener('click', (event) => this._onClick(event));
    this.root.addEventListener('submit', (event) => this._onSubmit(event));
    this._view().addEventListener('popstate', () => this._onPopState());
    this._startFragments();
    return this;
  }

  async go(url, { method = 'GET', body = null, push = true, replace = false, target = null, hash = '', occurrence = null, groups = null } = {}) {
    const view = this._view();
    let current = new URL(url, view.location.href);
    let hopMethod = method;
    let hopBody = body;
    let hint = target;
    // A fragment on this URL is the destination. The hash option is the
    // fragment to keep when the URL, and any later redirect, has none.
    let fragment = current.hash || hash || '';
    for (let hops = 0; ; hops += 1) {
      if (!_isAppUrl(current, view.location.origin)) {
        view.location.assign(current.href);
        return null;
      }
      const headers = {};
      if (hint) headers['X-Storeys-Target'] = hint;
      if (occurrence?.occurrence) headers['X-Storeys-Occurrence'] = occurrence.occurrence;
      if (occurrence?.source) headers['X-Storeys-Source'] = occurrence.source;
      const request = new HttpRequest({
        method: hopMethod,
        path: current.pathname,
        query: current.search,
        body: hopBody,
        headers,
      });
      request.occurrence = occurrence;
      request.groups = groups;
      const response = await this.handler.handle(request);
      if (response.unresolved && hopMethod === 'GET' && hops === 0 && !replace) {
        view.location.assign(current.href);
        return response;
      }
      const hop = navigationFor(response, hopMethod, hopBody);
      if (hop.follow) {
        if (hops >= this.maxRedirects) throw new Error(`Too many redirects from ${url}`);
        if (!hop.location) throw new Error('Redirect had no Location header');
        current = new URL(hop.location, current);
        if (current.hash) fragment = current.hash;
        if (!_isAppUrl(current, view.location.origin)) {
          view.location.assign(current.href);
          return response;
        }
        hopMethod = hop.method;
        hopBody = hop.body;
        hint = null;
        continue;
      }
      if (response.status !== 204) await this.swap(response, hint);
      const local = response.status === 204 && occurrence;
      if (!local) {
        const committed = response.status < 300 ? fragment : '';
        this._writeHistory(current, { push, replace, hash: committed });
        if (committed && this._ownsHash(committed)) await this._renderHash(committed, { push: false });
      }
      return response;
    }
  }

  async swap(response, targetHint = null) {
    const selector = response.target || targetHint || this.defaultTarget;
    const update = () => this._replace(response, selector);
    const doc = this._document();
    // Fragment fill rewrites the swapped HTML immediately, so a view transition
    // started here is skipped by the next navigation.
    if (this.fragments || typeof doc.startViewTransition !== 'function') {
      update();
    } else {
      await doc.startViewTransition(update).updateCallbackDone;
    }
    if (this.fragments) await this.fragments.refreshAll();
  }

  _onClick(event) {
    if (event.defaultPrevented || _isModifiedClick(event)) return;
    const origin = event.target?.closest ? event.target : event.target?.parentElement;
    const cancel = origin?.closest?.('[data-cancel]');
    if (cancel) {
      event.preventDefault();
      this._cancelDraft(cancel);
      return;
    }
    const link = origin?.closest?.('a[href]');
    if (!link || link.hasAttribute('download') || link.hasAttribute('data-server')) return;
    if (!_isSelfTarget(link.getAttribute('target'))) return;
    const href = link.getAttribute('href') || '';
    if (href.startsWith('#')) {
      if (!this._ownsHash(href)) return;
      event.preventDefault();
      this._renderHash(href, { push: true });
      return;
    }
    const view = this._view();
    const url = _resolveUrl(href, this._baseUrl());
    if (!_isAppUrl(url, view.location.origin)) return;
    event.preventDefault();
    const hash = this._ownsHash(url.hash) ? url.hash : '';
    this.go(`${url.pathname}${url.search}`, {
      target: link.getAttribute('data-target'),
      hash,
      occurrence: this.fragments?.occurrenceOf(link) || occurrenceFrom(link),
    });
  }

  _onSubmit(event) {
    if (event.defaultPrevented) return;
    const form = event.target;
    if (!form || typeof form.getAttribute !== 'function') return;
    const submitter = event.submitter;
    if (form.hasAttribute('data-server') || submitter?.hasAttribute?.('data-server')) return;
    const action = _submitterAttr(submitter, 'formaction', form.getAttribute('action'));
    const method = _navigationMethod(_submitterAttr(submitter, 'formmethod', form.getAttribute('method')));
    const enctype = _enctype(_submitterAttr(submitter, 'formenctype', form.getAttribute('enctype')));
    const browsingTarget = _submitterAttr(submitter, 'formtarget', form.getAttribute('target'));
    if (!_isSelfTarget(browsingTarget) || (method !== 'GET' && method !== 'POST')) return;
    const url = _resolveUrl(action, this._baseUrl());
    if (!_isAppUrl(url, this._view().location.origin)) return;
    event.preventDefault();
    const data = _formData(form, submitter);
    const target = form.getAttribute('data-target');
    const occurrence = this.fragments?.occurrenceOf(form) || occurrenceFrom(form);
    if (form.hasAttribute('data-dataset')) {
      const groups = collectForm(form, submitter);
      this.go(`${url.pathname}${url.search}`, {
        method,
        body: _formBody(data, enctype),
        target,
        occurrence,
        groups,
        push: false,
        replace: true,
      });
      return;
    }
    if (method === 'GET') {
      url.search = _queryParams(data).toString();
      url.hash = '';
      this.go(`${url.pathname}${url.search}`, { target, occurrence });
      return;
    }
    this.go(`${url.pathname}${url.search}`, { method, body: _formBody(data, enctype), target, occurrence });
  }

  async _cancelDraft(button) {
    const occurrence = this.fragments?.occurrenceOf(button) || occurrenceFrom(button);
    const settings = this.handler.settings || {};
    if (typeof settings.cancelDraft === 'function') {
      await settings.cancelDraft(occurrence, this.handler.ctx);
    }
    if (occurrence?.node && this.fragments) await this.fragments.refresh(occurrence.node);
  }

  _startFragments() {
    const settings = this.handler.settings || {};
    if (!settings.client || !this.handler.engine || typeof this._document()?.querySelectorAll !== 'function') return;
    const datasets = [];
    for (const resource of settings.fragmentDatasets || []) {
      datasets.push(settings.client.create_dataset(resource));
    }
    this.fragments = new Fragments({
      root: this._document(),
      engine: this.handler.engine,
      datasets,
      contextFor: (node) => settings.fragmentContext(node, this.handler.ctx),
    }).start();
    this.handler.ctx.fragments = this.fragments;
    if (typeof settings.bindFragments === 'function') {
      settings.bindFragments(this.fragments, this.handler.ctx);
    }
  }

  _baseUrl() {
    return this._document()?.baseURI || this._view().location.href;
  }

  _document() {
    return this.root.nodeType === 9 ? this.root : this.root.ownerDocument;
  }

  _view() {
    return this.root.defaultView || this.root.ownerDocument?.defaultView || globalThis;
  }

  _onPopState() {
    const view = this._view();
    const path = `${view.location.pathname}${view.location.search}`;
    const hash = view.location.hash || '';
    if (path === this._path) {
      if (hash === (this._hash || '')) return;
      if (hash && this._ownsHash(hash)) this._renderHash(hash, { push: false });
      else {
        this._clearHashTarget();
        this._hash = hash;
      }
      return;
    }
    this.go(path, { push: false, hash: this._ownsHash(hash) ? hash : '' });
  }

  async _renderHash(hash, { push = false } = {}) {
    const bare = String(hash || '').replace(/^#/, '');
    if (!bare) {
      this._clearHashTarget();
      this._hash = '';
      return null;
    }
    const view = this._view();
    const request = new HttpRequest({
      path: view.location.pathname,
      query: view.location.search,
      hash: bare,
    });
    const response = await this.handler.handleHash(request);
    if (!response) return null;
    const hop = navigationFor(response, 'GET', null);
    if (hop.follow) return this.go(hop.location, { push, replace: !push });
    if (!response.target) {
      throw new Error('A hash fragment view must set target so it does not replace the page');
    }
    this._hashTarget = response.target;
    if (response.status !== 204) await this.swap(response);
    if (push) {
      this._writeHistory(new URL(view.location.href), { push: true, replace: false, hash: `#${bare}` });
    } else {
      this._hash = `#${bare}`;
    }
    return response;
  }

  _ownsHash(hash) {
    const resolver = this.handler.hashResolver;
    if (!resolver?.compiled) return false;
    const bare = String(hash || '').replace(/^#/, '');
    if (!bare) return false;
    try {
      resolver.match(bare);
      return true;
    } catch {
      return false;
    }
  }

  _clearHashTarget() {
    if (!this._hashTarget) return;
    const node = this._document().querySelector(this._hashTarget);
    if (node) node.replaceChildren();
    this._hashTarget = null;
  }

  _writeHistory(url, { push, replace, hash = '' }) {
    const suffix = hash ? (String(hash).startsWith('#') ? String(hash) : `#${hash}`) : '';
    const next = `${url.pathname}${url.search}${suffix}`;
    const history = this._view().history;
    if (replace) history.replaceState({ storeys: true }, '', next);
    else if (push) history.pushState({ storeys: true }, '', next);
    this._path = `${url.pathname}${url.search}`;
    this._hash = suffix;
  }

  _replace(response, selector) {
    const content = response.content ?? '';
    const doc = new DOMParser().parseFromString(content, 'text/html');
    const page = this._document();
    const incoming = doc.querySelector(selector);
    const current = page.querySelector(selector);
    if (incoming && current) current.replaceWith(incoming);
    else if (current) current.replaceChildren(...doc.body.childNodes);
    else if (doc.body) page.body.replaceWith(doc.body);
    const title = doc.querySelector('title');
    if (title && title.textContent) page.title = title.textContent;
  }
}

export function navigationFor(response, method, body) {
  const status = response.status;
  const location = response.headers?.get?.('Location') ?? null;
  if (status === 301 || status === 302 || status === 303) {
    return { follow: true, method: 'GET', body: null, location };
  }
  if (status === 307 || status === 308) {
    return { follow: true, method, body, location };
  }
  return { follow: false, method, body, location: null };
}

function occurrenceFrom(node) {
  const host = node?.closest?.('[data-occurrence]') || node?.closest?.('[data-source]');
  if (!host) return null;
  return {
    occurrence: host.getAttribute('data-occurrence') || '',
    source: host.getAttribute('data-source') || '',
    node: host,
  };
}

function _isModifiedClick(event) {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0;
}

function _isSelfTarget(target) {
  const value = String(target ?? '').trim().toLowerCase();
  return value === '' || value === '_self';
}

function _isAppUrl(url, origin) {
  return !!url && (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === origin;
}

function _resolveUrl(raw, base) {
  try {
    return new URL(raw == null || raw === '' ? base : raw, base);
  } catch {
    return null;
  }
}

function _navigationMethod(raw) {
  return String(raw ?? 'GET').trim().toUpperCase();
}

function _submitterAttr(submitter, name, fallback) {
  if (submitter?.hasAttribute?.(name)) return submitter.getAttribute(name);
  return fallback;
}

function _enctype(raw) {
  return String(raw || 'application/x-www-form-urlencoded').trim().toLowerCase();
}

function _formBody(data, enctype) {
  if (enctype === 'multipart/form-data') return data;
  if (enctype === 'text/plain') {
    return [...data.entries()].map(([key, value]) => `${key}=${_entryText(value)}`).join('\r\n');
  }
  return _queryParams(data);
}

function _queryParams(data) {
  const params = new URLSearchParams();
  for (const [key, value] of data.entries()) params.append(key, _entryText(value));
  return params;
}

function _entryText(value) {
  if (typeof File !== 'undefined' && value instanceof File) return value.name;
  return String(value);
}

function _formData(form, submitter) {
  if (!submitter) return new FormData(form);
  if (_formDataAcceptsSubmitter()) {
    try {
      return new FormData(form, submitter);
    } catch {
      // The runtime FormData does not take a submitter. Fall through.
    }
  }
  const data = new FormData(form);
  _appendSubmitter(data, submitter);
  return data;
}

let _submitterSupported;

function _formDataAcceptsSubmitter() {
  if (_submitterSupported != null) return _submitterSupported;
  const document = globalThis.document;
  if (!document?.createElement) {
    _submitterSupported = false;
    return false;
  }
  try {
    const form = document.createElement('form');
    const button = document.createElement('button');
    button.name = 'storeys_probe';
    button.value = '1';
    form.append(button);
    const data = new FormData(form, button);
    _submitterSupported = data.get('storeys_probe') === '1';
  } catch {
    _submitterSupported = false;
  }
  return _submitterSupported;
}

function _appendSubmitter(data, submitter) {
  const name = _controlAttr(submitter, 'name');
  if (!name) return;
  if (_controlAttr(submitter, 'type').toLowerCase() === 'image') {
    data.append(`${name}.x`, _coordinate(submitter, 'x'));
    data.append(`${name}.y`, _coordinate(submitter, 'y'));
    return;
  }
  data.append(name, _controlAttr(submitter, 'value'));
}

function _controlAttr(control, name) {
  if (control?.hasAttribute?.(name)) return control.getAttribute(name) ?? '';
  if (control && control[name] != null && typeof control[name] !== 'function') return String(control[name]);
  return '';
}

function _coordinate(control, axis) {
  const value = _controlAttr(control, axis);
  return value === '' ? '0' : value;
}
