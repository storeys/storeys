// The only DOM module. Link clicks and form submits go through the handler,
// back/forward re-dispatches, and the response is swapped into `response.target`
// (or <main>) inside document.startViewTransition() when the browser has it.
// 301/302/303 are followed as GET. 307/308 keep the method and body (the 2016
// code typo'd this and dropped it).
//
// A response with unresolved: true on a GET navigation is handed to the server
// with location.assign. Forms and links marked data-server are left alone so
// the write hits Django. The client never treats that as optional security.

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
  }

  start() {
    this.listen();
    const view = this._view();
    return this.go(`${view.location.pathname}${view.location.search}`, { push: false, replace: true });
  }

  listen() {
    if (this.listening) return this;
    this.listening = true;
    this.root.addEventListener('click', (event) => this._onClick(event));
    this.root.addEventListener('submit', (event) => this._onSubmit(event));
    this._view().addEventListener('popstate', () => {
      const view = this._view();
      this.go(`${view.location.pathname}${view.location.search}`, { push: false });
    });
    return this;
  }

  async go(url, { method = 'GET', body = null, push = true, replace = false, target = null } = {}) {
    const view = this._view();
    let current = new URL(url, view.location.href);
    let hopMethod = method;
    let hopBody = body;
    let hint = target;
    for (let hops = 0; ; hops += 1) {
      const request = new HttpRequest({
        method: hopMethod,
        path: current.pathname,
        query: current.search,
        body: hopBody,
        headers: hint ? { 'X-Storeys-Target': hint } : {},
      });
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
        hopMethod = hop.method;
        hopBody = hop.body;
        hint = null;
        continue;
      }
      if (response.status !== 204) await this.swap(response, hint);
      this._writeHistory(current, { push, replace });
      return response;
    }
  }

  async swap(response, targetHint = null) {
    const selector = response.target || targetHint || this.defaultTarget;
    const update = () => this._replace(response, selector);
    const doc = this._document();
    if (typeof doc.startViewTransition !== 'function') {
      update();
      return;
    }
    await doc.startViewTransition(update).updateCallbackDone;
  }

  _onClick(event) {
    const origin = event.target?.closest ? event.target : event.target?.parentElement;
    const link = origin?.closest?.('a[href]');
    if (!link || link.target || link.hasAttribute('download') || link.hasAttribute('data-server')) return;
    const href = link.getAttribute('href') || '';
    if (href.startsWith('#')) return;
    if (link.protocol !== 'http:' && link.protocol !== 'https:') return;
    const view = this._view();
    if (link.origin !== view.location.origin) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    this.go(`${link.pathname}${link.search}`, { target: link.getAttribute('data-target') });
  }

  _onSubmit(event) {
    const form = event.target;
    if (!form || typeof form.getAttribute !== 'function') return;
    if (form.hasAttribute('data-server')) return;
    event.preventDefault();
    const method = (form.getAttribute('method') || 'GET').toUpperCase();
    const action = form.getAttribute('action') || this._view().location.pathname;
    const data = new FormData(form);
    const hasFile = [...data.values()].some((value) => typeof File !== 'undefined' && value instanceof File && value.size > 0);
    const body = hasFile ? data : new URLSearchParams(data);
    const target = form.getAttribute('data-target');
    const view = this._view();
    if (method === 'GET') {
      const url = new URL(action, view.location.href);
      url.search = body.toString();
      this.go(`${url.pathname}${url.search}`, { target });
      return;
    }
    this.go(action, { method, body, target });
  }

  _document() {
    return this.root.nodeType === 9 ? this.root : this.root.ownerDocument;
  }

  _view() {
    return this.root.defaultView || this.root.ownerDocument?.defaultView || globalThis;
  }

  _writeHistory(url, { push, replace }) {
    const next = `${url.pathname}${url.search}`;
    const history = this._view().history;
    if (replace) history.replaceState({ storeys: true }, '', next);
    else if (push) history.pushState({ storeys: true }, '', next);
  }

  _replace(response, selector) {
    const content = response.content ?? '';
    const doc = new DOMParser().parseFromString(content, 'text/html');
    const page = this._document();
    const incoming = doc.querySelector(selector);
    const current = page.querySelector(selector);
    if (incoming && current) current.replaceWith(incoming);
    else if (current) current.textContent = content;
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
