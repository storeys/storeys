// Templates are Jinja2 syntax rendered by nunjucks 3.2.4.
//
// nunjucks is still the practical engine: it has extends/include/macros, an
// async loader (so templates can be fetched, or later read from a package),
// and a precompile path that does not call `new Function` at render time.
// Maintained alternatives were a worse fit for this library. un-jinja has no
// inheritance. minijinja-js (3.1, 2026) is closer to Jinja2 and needs no eval,
// but its loader is synchronous, its author says the wasm build is the wrong
// size for real browser rendering, and filters cannot be async. binja targets
// Bun. The loader seam below is what a later swap would replace.
//
// Globals match a Django Jinja2 environment: url(), static(), csrf_input(),
// plus None / True / False and an `is none` test. See the README for the gaps
// (slices, `== None`, no Python dict methods).

import nunjucks from 'nunjucks';
import { AppDirsLoader, checkTemplateName } from './loader.js';

export class TemplateEngine {
  constructor({
    loader = null,
    apps = [],
    appRoot = '',
    readSource = null,
    compiled = null,
    staticUrl = '/static/',
    csrfToken = () => '',
    autoescape = true,
    cache = true,
  } = {}) {
    this.staticUrl = staticUrl;
    this.csrfToken = csrfToken;
    this.resolver = null;
    this.hashResolver = null;
    this.loader = loader || new AppDirsLoader({ apps, appRoot, readSource, compiled });
    this._sources = new Map();
    this.env = new nunjucks.Environment(new _NunjucksLoader(this.loader, { cache, sources: this._sources }), {
      autoescape,
      throwOnUndefined: false,
    });
    _installGlobals(this.env, this);
  }

  async preload(names) {
    for (const name of names) {
      if (this._sources.has(name) || this.loader.getCompiled?.(name)) continue;
      const src = await this.loader.getSource(name);
      if (typeof src === 'string') this._sources.set(name, src);
    }
    return this;
  }

  useResolver(resolver) {
    this.resolver = resolver;
    return this;
  }

  useHashResolver(resolver) {
    this.hashResolver = resolver;
    return this;
  }

  addGlobal(name, value) {
    this.env.addGlobal(name, value);
    return this;
  }

  render(name, context = {}) {
    return new Promise((resolve, reject) => {
      this.env.render(name, context, (err, html) => (err ? reject(err) : resolve(html)));
    });
  }
}

class _NunjucksLoader {
  async = true;

  constructor(loader, { cache = true, sources = new Map() } = {}) {
    this.loader = loader;
    this.cacheTemplates = cache;
    this.sources = sources;
  }

  getSource(name, callback) {
    let compiled = null;
    try {
      checkTemplateName(name);
      compiled = this.loader.getCompiled?.(name) ?? null;
    } catch (err) {
      callback(err);
      return;
    }
    if (compiled) {
      callback(null, {
        src: { type: 'code', obj: compiled },
        path: name,
        noCache: !this.cacheTemplates,
      });
      return;
    }
    if (this.sources.has(name)) {
      callback(null, { src: this.sources.get(name), path: name, noCache: !this.cacheTemplates });
      return;
    }
    const finish = (src) => {
      if (typeof src !== 'string') callback(new Error(`Template "${name}" not found`));
      else {
        if (this.cacheTemplates) this.sources.set(name, src);
        callback(null, { src, path: name, noCache: !this.cacheTemplates });
      }
    };
    let pending;
    try {
      pending = this.loader.getSource(name);
    } catch (err) {
      callback(err);
      return;
    }
    if (pending && typeof pending.then === 'function') pending.then(finish, (err) => callback(err));
    else finish(pending);
  }
}

function _installGlobals(env, engine) {
  env.addGlobal('None', null);
  env.addGlobal('True', true);
  env.addGlobal('False', false);
  env.addGlobal('url', (name, kwargs) => _url(engine, name, kwargs));
  env.addGlobal('hashurl', (name, kwargs) => _hashUrl(engine, name, kwargs));
  env.addGlobal('static', (path) => _static(engine, path));
  env.addGlobal('csrf_input', () => _csrfInput(engine));
  env.addTest('none', (value) => value === null);
}

function _url(engine, name, kwargs) {
  if (!engine.resolver) {
    throw new Error('url() needs a resolver. Call handler.start() or engine.useResolver() first.');
  }
  return engine.resolver.reverse(name, _keywordArgs(kwargs));
}

function _hashUrl(engine, name, kwargs) {
  if (!engine.hashResolver) {
    throw new Error('hashurl() needs ROOT_HASHCONF. Call handler.start() or engine.useHashResolver() first.');
  }
  const path = engine.hashResolver.reverse(name, _keywordArgs(kwargs));
  return `#${path.replace(/^\//, '')}`;
}

function _keywordArgs(kwargs) {
  if (!kwargs || typeof kwargs !== 'object' || !kwargs.__keywords) return {};
  const values = { ...kwargs };
  delete values.__keywords;
  return values;
}

function _static(engine, path) {
  const base = engine.staticUrl.endsWith('/') ? engine.staticUrl : `${engine.staticUrl}/`;
  return base + String(path ?? '').replace(/^\//, '');
}

function _csrfInput(engine) {
  const token = String(engine.csrfToken() ?? '');
  return new nunjucks.runtime.SafeString(
    `<input type="hidden" name="csrfmiddlewaretoken" value="${_escapeAttr(token)}">`,
  );
}

function _escapeAttr(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
