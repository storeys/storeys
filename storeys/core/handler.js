// Request → middleware → view → response.
// Middleware is Django's current shape: (getResponse, ctx) => (request) => response.
// The first entry in MIDDLEWARE is the outermost. APPEND_SLASH, when left on,
// redirects a GET/HEAD miss to the slashed path the way CommonMiddleware does.

import { configure } from '../conf/settings.js';
import { DataClient } from '../data/client.js';
import { Http404, HttpResponse, HttpResponseRedirect, PermissionDenied } from '../http.js';
import { Resolver, Resolver404 } from './resolver.js';

export class Handler {
  constructor(settings, engine = null, { data = null } = {}) {
    this.settings = configure(settings);
    this.engine = engine;
    this.csrfToken = typeof this.settings.csrfToken === 'function' ? this.settings.csrfToken : () => '';
    this.data = data || this.settings.data || new DataClient({
      csrfToken: () => this.csrfToken(),
      csrfHeader: this.settings.CSRF_HEADER,
    });
    this.resolver = new Resolver(this.settings.ROOT_URLCONF || []);
    this.hashResolver = new Resolver(this.settings.ROOT_HASHCONF || []);
    this.ctx = {
      settings: this.settings,
      engine: this.engine,
      resolver: this.resolver,
      hashResolver: this.hashResolver,
      data: this.data,
      csrfToken: () => this.csrfToken(),
      client: this.settings.client || null,
      editors: this.settings.editors || null,
      fragments: null,
    };
    const middleware = this.settings.MIDDLEWARE || [];
    this.chain = [...middleware].reverse().reduce(
      (next, factory) => factory(next, this.ctx),
      (request) => this._view(request),
    );
    this.fragmentChain = [...middleware].reverse().reduce(
      (next, factory) => factory(next, this.ctx),
      (request) => this._fragmentView(request),
    );
  }

  async start() {
    await this.resolver.load();
    await this.hashResolver.load();
    if (this.engine) {
      this.engine.useResolver(this.resolver);
      this.engine.useHashResolver(this.hashResolver);
    }
    return this;
  }

  async handle(request) {
    if (!this.resolver.compiled) await this.start();
    try {
      const response = await this.chain(request);
      if (!(response instanceof HttpResponse)) {
        throw new Error('A view must return an HttpResponse');
      }
      return response;
    } catch (err) {
      if (err instanceof Resolver404) {
        const slashed = await this._appendSlash(request);
        if (slashed) return slashed;
        return this._fail(request, 404, 'Not found', true);
      }
      if (err instanceof Http404) return this._fail(request, 404, 'Not found', false);
      if (err instanceof PermissionDenied) return this._fail(request, 403, 'Forbidden', false);
      throw err;
    }
  }

  /**
   * Resolve `request.hash` against ROOT_HASHCONF. An unknown or empty hash
   * returns null so the browser can keep it as an in-page anchor. A matched
   * fragment view runs the same middleware as a page view. APPEND_SLASH does
   * not apply: a hash is not a path.
   */
  async handleHash(request) {
    if (!this.hashResolver.compiled) await this.start();
    try {
      const response = await this.fragmentChain(request);
      if (response == null) return null;
      if (!(response instanceof HttpResponse)) {
        throw new Error('A view must return an HttpResponse');
      }
      return response;
    } catch (err) {
      if (err instanceof Http404) return this._fail(request, 404, 'Not found', false);
      if (err instanceof PermissionDenied) return this._fail(request, 403, 'Forbidden', false);
      throw err;
    }
  }

  async _view(request) {
    const match = await this.resolver.resolve(request.path);
    request.resolverMatch = match;
    const view = match.view;
    if (typeof view === 'function') return view(request, match.kwargs, this.ctx);
    if (view && typeof view.dispatch === 'function') return view.dispatch(request, match.kwargs, this.ctx);
    throw new Error('URL pattern matched a view that is not callable and has no dispatch()');
  }

  async _fragmentView(request) {
    const hash = String(request.hash || '').replace(/^#/, '');
    if (!hash) return null;
    let match;
    try {
      match = this.hashResolver.match(hash);
    } catch (err) {
      if (err instanceof Resolver404) return null;
      throw err;
    }
    request.resolverMatch = match;
    request.fragment = true;
    const view = match.view;
    if (typeof view === 'function') return view(request, match.kwargs, this.ctx);
    if (view && typeof view.dispatch === 'function') return view.dispatch(request, match.kwargs, this.ctx);
    throw new Error('Hash pattern matched a view that is not callable and has no dispatch()');
  }

  async _appendSlash(request) {
    if (this.settings.APPEND_SLASH === false) return null;
    if (request.method !== 'GET' && request.method !== 'HEAD') return null;
    if (request.path.endsWith('/')) return null;
    try {
      await this.resolver.resolve(`${request.path}/`);
    } catch (err) {
      if (err instanceof Resolver404) return null;
      throw err;
    }
    const query = request.GET.toString();
    const location = query ? `${request.path}/?${query}` : `${request.path}/`;
    return new HttpResponseRedirect(location, 301);
  }

  _fail(request, status, message, unresolved) {
    const hook = status === 404 ? this.settings.handler404 : status === 403 ? this.settings.handler403 : null;
    if (typeof hook === 'function') return hook(request, this.ctx);
    const response = new HttpResponse(message, { status });
    response.unresolved = unresolved;
    return response;
  }
}
