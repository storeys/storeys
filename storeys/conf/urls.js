// URL conf entries. An app module default-exports an array of these
// (or named-exports `urlpatterns`). Routes have no leading slash, as in Django.

export function path(route, view, name = null) {
  if (typeof route !== 'string') throw new TypeError('path() route must be a string');
  if (view == null) throw new TypeError('path() needs a view or include()');
  return { kind: 'path', route, view, name };
}

export function re_path(route, view, name = null) {
  if (typeof route !== 'string') throw new TypeError('re_path() route must be a string');
  if (view == null) throw new TypeError('re_path() needs a view or include()');
  return { kind: 're_path', route, view, name };
}

/**
 * include(() => import('./receipts/urls.js'), 'receipts')
 * include(patterns, 'books')
 *
 * A module path string is rejected: the 2016 code lazy-loaded RequireJS
 * modules by name, and vONE uses a dynamic import so the browser can split apps.
 */
export function include(target, namespace = null) {
  if (typeof target === 'string') {
    throw new TypeError(
      `include("${target}") got a module path. Pass a pattern list or include(() => import("${target}")).`,
    );
  }
  if (target == null) throw new TypeError('include() needs a pattern list or a loader function');
  return { include: target, namespace };
}
