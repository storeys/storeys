// Wires settings, the template engine, the handler, and (in a page) the browser.
// Construct, start, then handle or listen. listen() does not navigate: the host
// page is often not itself a client route, so the caller paints with go() or start().

import { Browser } from './browser.js';
import { readCsrfCookie } from './contrib/auth.js';
import { configure } from './conf/settings.js';
import { Handler } from './core/handler.js';
import { TemplateEngine } from './template/engine.js';

export class Storeys {
  constructor(settings, options = {}) {
    const configured = configure(settings);
    const csrfToken = options.csrfToken || configured.csrfToken || (() => readCsrfCookie(configured.CSRF_COOKIE));
    configured.csrfToken = csrfToken;
    this.settings = configured;
    this.engine = options.engine || new TemplateEngine({
      loader: options.loader,
      apps: configured.INSTALLED_APPS,
      appRoot: options.appRoot ?? '',
      readSource: options.readSource,
      compiled: options.compiled,
      staticUrl: configured.STATIC_URL,
      csrfToken,
    });
    this.handler = new Handler(configured, this.engine, { data: options.data });
  }

  start() {
    return this.handler.start().then(() => this);
  }

  handle(request) {
    return this.handler.handle(request);
  }

  reverse(name, kwargs) {
    return this.handler.resolver.reverse(name, kwargs);
  }

  reverseHash(name, kwargs) {
    const path = this.handler.hashResolver.reverse(name, kwargs);
    return `#${path.replace(/^\//, '')}`;
  }

  render(name, context) {
    return this.engine.render(name, context);
  }

  listen(options) {
    return new Browser(this.handler, options).listen();
  }
}
