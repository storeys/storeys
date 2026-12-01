// Class-based views, as in django.views.generic. One instance is shared, so
// per-request state lives in the arguments, not on `this`.

import { HttpResponse, HttpResponseRedirect } from '../http.js';

export class View {
  static asView(options = {}) {
    // Class fields run after super() and would clobber options set in a constructor.
    return Object.assign(new this(), options);
  }

  async dispatch(request, kwargs, ctx) {
    const name = _methodName(this, request.method);
    const handler = name ? this[name] : null;
    if (typeof handler !== 'function') {
      return new HttpResponse('Method not allowed', {
        status: 405,
        headers: { Allow: _allowed(this) },
      });
    }
    return handler.call(this, request, kwargs, ctx);
  }
}

export class TemplateView extends View {
  templateName = null;
  target = null;

  async get(request, kwargs, ctx) {
    const extra = await this.getContextData(request, kwargs, ctx);
    const context = {
      request,
      csrf_token: ctx.csrfToken ? ctx.csrfToken() : '',
      ...kwargs,
      ...extra,
    };
    const html = await ctx.engine.render(this.templateName, context);
    return new HttpResponse(html, { target: this.target });
  }

  async getContextData() {
    return {};
  }
}

export class RedirectView extends View {
  url = null;
  patternName = null;
  permanent = false;

  async get(request, kwargs, ctx) {
    const location = this.url || ctx.resolver.reverse(this.patternName, kwargs);
    return new HttpResponseRedirect(location, this.permanent ? 301 : 302);
  }
}

function _methodName(view, method) {
  const name = method.toLowerCase();
  if (name === 'head' && typeof view.head !== 'function' && typeof view.get === 'function') return 'get';
  return name;
}

function _allowed(view) {
  const methods = ['get', 'post', 'put', 'patch', 'delete'];
  const present = methods.filter((method) => typeof view[method] === 'function');
  if (present.includes('get') && typeof view.head !== 'function') present.push('head');
  return present.map((method) => method.toUpperCase()).join(', ');
}
