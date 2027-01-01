# storeys

vONE is a small browser library that gives a web project Django's layout: settings, apps, URL confs, middleware, class-based views, and Jinja2 templates. Navigation uses the History API, and swaps run inside [View Transitions](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API) when the browser has them.

This is a rewrite. The 2016 tree (RequireJS, jQuery, jQTouch, the zousan Promise shim, xregexp) is not on this line. Native ES modules, `fetch`, and `Promise` are the platform. There is no build step for the library itself.

The client is untrusted. `loginRequired`, `request.user`, and a hidden link are advisory. The server enforces every read and write.

## Layout

```
storeys/
  index.js                 public exports
  app.js                   Storeys, the object a page constructs
  http.js                  HttpRequest, HttpResponse, Http404, PermissionDenied
  conf/urls.js             path(), re_path(), include()
  conf/settings.js         configure() and default settings
  core/resolver.js         resolve() and reverse()
  core/handler.js          middleware, then the view
  views/generic.js         View, TemplateView, RedirectView
  contrib/auth.js          loginRequired, sessionUser, the CSRF cookie reader
  template/engine.js       Jinja2 syntax on nunjucks, with url/hashurl/static/csrf_input
  template/loader.js       per-app template directories
  template/precompile.js   Node-only helper for a strict CSP
  data/client.js           DataClient (fetch) and MemoryData (reads only)
  browser.js               clicks, forms, history, hash fragments, view transitions
  offline/                 cache, outbox, connectivity, service worker
example/                   a receipts app in that shape, including hashes.js and offline.html
vendor/nunjucks-esm.js     import-map target for nunjucks' UMD build
vendor/dataset.js/         pinned dataset.js revision for the no-bundler example
```

An application looks like a Django project:

```
example/
  settings.js
  urls.js
  index.html
  app/templates/app/base.html
  app/templates/app/index.html
  receipts/urls.js
  receipts/views.js
  receipts/templates/receipts/list.html
  receipts/templates/receipts/detail.html
  receipts/templates/receipts/note.html
  hashes.js
```

Templates live at `<app>/templates/<app>/…`, the same convention as Django's app directories loader. `INSTALLED_APPS` order wins when two apps ship the same name.

## Run the example

```bash
npm install
npm test                 # node:test, no browser
npm run test:browser     # headless Chrome: list, click a receipt, go back
npm run serve            # http://127.0.0.1:8765/example/index.html
                         # /receipts/ and other client routes reload the same shell
```

`?selftest=1` on the example page runs the same click-and-back script the browser test drives.

nunjucks 3.2.4 has no ES module build. The example loads `nunjucks/browser/nunjucks.min.js` and maps the bare specifier `nunjucks` at `vendor/nunjucks-esm.js`. A page that imports storeys needs that import map, because `template/engine.js` imports `nunjucks`.

## Usage

```js
import { include, path } from './storeys/conf/urls.js';
import { TemplateView } from './storeys/views/generic.js';

export default [
  path('', TemplateView.asView({ templateName: 'app/index.html' }), 'home'),
  path('receipts/', include(() => import('./receipts/urls.js'), 'receipts')),
];
```

```js
import { Storeys } from './storeys/index.js';
import settings from './settings.js';

const app = await new Storeys(settings, {
  appRoot: new URL('./', import.meta.url).pathname,
  readSource: async (path) => {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`${res.status} ${path}`);
    return res.text();
  },
}).start();

// Paint the current URL when the document was served on a client route.
// Opening /example/index.html still starts at /.
const browser = app.listen();
await browser.start();
```

`settings.js` is `configure({ INSTALLED_APPS, ROOT_URLCONF, MIDDLEWARE, LOGIN_URL, STATIC_URL, … })`. Extra keys are kept. `fetchUser(request)` supplies `request.user` through the `sessionUser` middleware. `data` is the object views call (`ctx.data.get('/api/receipts/')`). From an installed package the same entry points are `import { Storeys, path, include, loginRequired } from 'storeys'`. The example in this repo uses relative paths, because that is what the browser loads with no bundler.

URL routes have no leading slash. `path()` converters are `int`, `str`, `slug`, `uuid`, and `path`. A bare `<pk>` is `str`. `int` values come back as numbers. `uuid` comes back as a string, not a UUID object. `re_path()` accepts Python's `(?P<name>…)` and should be anchored with `^` and `$` the way Django's is. `include()` takes a pattern list or `() => import('./app/urls.js')`, plus an optional namespace. A module may also export `appName`; that namespace is used when `include()` omits one. Names are reversed as `namespace:name`. vONE does not implement Django's `current_app`: mount an app twice by giving each `include()` its own namespace.

`reverse()` runs after `start()` (which loads every `include()`). It rebuilds a URL from literals and named groups, and rejects a value that does not match its group. A leftover quantifier or alternation raises `NoReverseMatch`.

Middleware is `(getResponse, ctx) => (request) => response`. The first entry in `MIDDLEWARE` is the outermost. `ctx` carries `settings`, `engine`, `resolver`, `data`, and `csrfToken`. `APPEND_SLASH` defaults to on: a GET or HEAD that misses, but would hit with a trailing slash, is a 301, as in Django's `CommonMiddleware`.

`View.asView()`, `TemplateView`, and `RedirectView` are classes. `HEAD` with no `head()` method calls `get()`. A view returns an `HttpResponse`. `Http404` and `PermissionDenied` become 404 and 403. A miss (no pattern matched) is also a 404, with `response.unresolved` set, and the browser then calls `location.assign` so the server can answer. A view that raises `Http404` does not: the client renders that 404. `handler404` and `handler403` on settings replace the default pages.

`loginRequired(view)` redirects an anonymous user to `LOGIN_URL?next=`. That is a navigation hint. It does not check a credential.

## Browser

`browser.js` is the only module that touches the DOM.

- A click is handled when every one of these holds: the resolved URL is same-origin `http:` or `https:`, there is no `download` and no `data-server`, `target` is empty or `_self`, the click is the primary button with no modifier key, and the event is not already cancelled. A cross-origin or protocol-relative `href`, `mailto:`, `javascript:`, `data:`, `target="_blank"`, a named frame, `_parent`, `_top`, a download, or a modified click stays a normal browser navigation.
- A submit is handled on the same terms. The submitter's `formaction`, `formmethod`, `formenctype`, and `formtarget` win over the form, and `formaction` is resolved the same way as `action`. The clicked submitter's name and value are included; an image submitter contributes `name.x` and `name.y`. A submitter with no name adds nothing. Only GET and POST are handled. GET always puts the successful controls and the submitter in the action's query string, replacing any query that was already there, whatever the enctype. A file field on GET contributes the file name. `method="dialog"` and any other method stay native. `data-server` on the form or the submitter leaves the request to the browser, which is how a write reaches Django.
- `data-target="#main"` on a link or form sets `X-Storeys-Target` and is the swap selector when the response does not name one. The default selector is `main`.
- `ROOT_HASHCONF` is a second URL conf matched against `location.hash` (no `#`). A hit renders that view into `response.target` and leaves the rest of the page. A miss stays an ordinary in-page anchor, so `#section` still scrolls. `{{ hashurl('note', pk=receipt.id) }}` reverses a fragment name to `#note/1/`. A fragment view has to set `target`; otherwise it would replace the page. `data-target` and hash routes work together: one is a selector on a path navigation, the other is a route in the hash.
- Same-origin redirects are followed. 301, 302, and 303 become GET. 307 and 308 keep the method and body. A redirect fragment replaces the one the navigation started with; if the target has none, the original fragment is kept. A hash view that returns a redirect is followed the same way: the fragment on its Location is opened, and a Location with no fragment navigates to that path without one. A Location that is cross-origin, protocol-relative to another host, or not `http:` / `https:` (`mailto:`, `javascript:`, `data:`) is assigned in the browser and is not fetched as a local path.
- Back and forward re-dispatch through `popstate`. A hash-only change does not re-render the page view.

## Templates

Templates are Jinja2, so a Django project can render the same files with its Jinja2 backend. The client engine is [nunjucks](https://mozilla.github.io/nunjucks/) 3.2.4 (April 2023, the current release). It is the practical choice, not the ideal one:

| Engine | Why it lost or won |
| --- | --- |
| nunjucks 3.2.4 | `extends`, `include`, macros, an async loader, and a precompile path. Last release 2023. Compiles with `new Function` unless templates are precompiled. |
| [minijinja-js](https://github.com/mitsuhiko/minijinja) 3.x | Closest semantics, actively maintained, no `eval`. The loader is synchronous, filters cannot be async, and the author describes the wasm build as the wrong size for real browser rendering. |
| un-jinja | Small and current, but no `extends` / `include` / macros. |
| binja | Bun, not a browser import map. |

The loader is a seam (`getSource(name)` plus optional `getCompiled(name)`), so a later engine can replace nunjucks without views changing.

Call globals the way Django's Jinja2 environment does, not with Django template tags:

```jinja
<a href="{{ url('receipts:detail', pk=receipt.id) }}">{{ receipt.title }}</a>
<a href="{{ hashurl('note', pk=receipt.id) }}">Note</a>
<link rel="stylesheet" href="{{ static('app/app.css') }}">
{{ csrf_input() }}
```

`TemplateView` also puts `csrf_token` (the raw token) and `request` in the context. `None`, `True`, and `False` are globals. `{% if value is none %}` is true only for `null`.

On the server, the same calls need the same globals. Django does not add them for you:

```python
from django.urls import reverse
from jinja2 import Environment
from markupsafe import Markup

def environment(**options):
    env = Environment(**options)
    env.globals.update({
        "url": lambda name, *args, **kwargs: reverse(name, args=args, kwargs=kwargs),
        # Hash routes are not in Django's resolver. Provide hashurl if templates call it.
        "hashurl": lambda name, **kwargs: f"#{name}/",
        "static": lambda path: f"/static/{path.lstrip('/')}",
        "csrf_input": lambda: Markup(
            '<input type="hidden" name="csrfmiddlewaretoken" value="…">'
        ),
    })
    return env
```

`test/jinja_parity.py` renders the example pages with Django 6.1's Jinja2 backend and compares them to storeys. They match once whitespace is collapsed. It is not part of `npm test`.

Gaps, if a template is shared with Jinja2:

- There is no slice syntax (`items[1:]`). Slice in the view, or pass the slice in the context.
- `missing == None` is true in JavaScript, because a missing value is `undefined` and `undefined == null`. Prefer `is none` or `is undefined`.
- nunjucks does not add Python's dict methods (`items`, `keys`, `get`, …). Those names stay ordinary fields, which a receipts app wants.
- `uuid` path values are strings.

### Strict CSP

nunjucks compiles a template with `new Function` (`src/environment.js`). A page with a strict CSP can instead precompile in Node and pass the objects in. Rendering those objects does not call `new Function`:

```js
import { precompile } from 'storeys/template/precompile';
import { readFileSync } from 'node:fs';

const compiled = {
  'app/index.html': precompile('app/index.html', readFileSync('app/templates/app/index.html', 'utf8')),
};
```

```js
new Storeys(settings, { compiled, csrfToken });
```

`storeys/template/precompile.js` is Node-only (`node:vm`). Do not import it from a page. A compiled name wins over `readSource`, so a project can mix both while it moves.

## Data

`DataClient` is a `fetch` wrapper: `credentials: 'same-origin'`, JSON in and out, and the CSRF header (`X-CSRFToken` by default) on methods other than GET, HEAD, and OPTIONS. Status 404 becomes `Http404`. Status 403 becomes `PermissionDenied`. Anything else with a failed status throws an `Error` with `.status`. It does not decide that the call was allowed.

`MemoryData` serves cloned reads for the example and for tests. `post()` throws. Writes go to the server.

## Offline

`OfflineData` is a `ctx.data` implementation. It takes a `transport` (a `DataClient`, or anything with `get` / `post` / `request`), a `store`, a `Connectivity`, and a required `identity` (a user id, or `{ id }` / `{ userId }` / `{ pk }`). Online reads go to the transport and are copied into the store under that identity. Offline reads come back from that namespace only. Offline writes, and writes that fail before any HTTP status, are appended to a `WriteQueue` keyed by the same identity and replayed when `Connectivity` fires `online`. Enqueue, remove, and clear of one queue key are atomic. `IndexedDbStore` does each of those in one IndexedDB transaction on the database name, and each queued item is its own auto-increment record, so two tabs (two store objects, one database) cannot drop an append. Replay is coordinated across tabs: `navigator.locks` when the browser has it, otherwise a claim record with an owner and expiry written in the same transaction as the read. A crashed tab's claim expires and another tab retries that item. Each queued item keeps a stable `idempotencyKey`, sent as the `Idempotency-Key` header on every attempt, including retries. The server must treat a repeated key as the same write. `DataClient` sets the header; a custom transport should forward `headers` from `request`. `MemoryStore` is one map in one realm. A custom store is that same scope unless it implements `enqueueItem`, `listItems`, `removeItem`, `clearItems`, `claimItem`, and `releaseClaim`. Opening `IndexedDbStore` closes itself on `versionchange`. If another tab holds the previous version, the open fires `blocked` and rejects with `BlockedError` after `upgradeTimeout` (four seconds unless you pass another). Listen with `store.addEventListener('blocked', ...)` and show a retry. A queued write from one account is never sent after `rotate()` to another. `DataClient` builds the request, including JSON, before it calls `fetch`. A `RequestError` from that step (a `BigInt`, a circular value, a bad URL or header) is not queued. Only a `NetworkError`, raised by `fetch` itself, is queued. Abort and timeout are not. An HTTP 4xx or 5xx is the server's answer and is not queued. On replay, a `RequestError` is skipped so a poisoned entry does not block the rest of the queue; a `NetworkError` or an HTTP error stops there and leaves the tail. The server stays the authority.

`null`, `undefined`, and `''` are rejected. A logged-out session still needs an explicit id, such as `'anonymous'`. On logout call `clear()`, which deletes that identity's cached responses and its queue. On account change call `rotate(nextId)`, which switches the namespace and does not read or replay the previous account. `clear()` does not delete the other account's keys. Pass `shell: shellForServiceWorker()` so logout and rotation also drop or switch the service-worker cache. Cache names are `storeys-shell:<namespace>:v1:<identity>` and `storeys-shell:<namespace>:meta`. `namespace` matches `/^[a-z0-9-]+$/` and defaults to `default`. Pass it to `registerCache({ namespace, script, identity, urls })` (it is set on the worker script URL as `?namespace=`) or to `createShell({ namespace })`. Cleanup of old shell cache versions deletes only names in that namespace. Without an active identity the worker does not answer from a cache, so one account's shell is not served to the next.

The worker stores each controlled client’s identity in that namespace’s meta cache and restores the map when the browser restarts the worker, before it answers a fetch. A fetch uses the client that made it (`clientId`, or `resultingClientId` when a navigation has no client yet). A navigation that replaces a client keeps that client’s identity. A tab with no identity is fetched from the network and is not served another tab’s cache. `clear()` drops that client’s record and deletes the account cache once no client still claims it. A fetch that arrives while the restore is still running waits for it. A later identity message for the same client wins over a restore that is still in flight. A stored value that is not an encoded identity is erased and treated as logged out.

`clear()`, `rotate()`, and a newer `replay()` cancel a replay that is already running. `replay()` rejects with `AbortError` when that happens. Before each send it checks that the entry is still queued and still belongs to the current identity, so a write removed during replay is not sent, and a write enqueued during replay is picked up by the same pass when the replay was not cancelled. A custom transport should honor the `signal` on `request`, as `DataClient` does, so a fetch already on the wire is aborted too.

`IndexedDbStore` is the browser store. `MemoryStore` is the same methods for tests. A Capacitor, Tauri, or `file:` shell passes its own store and transport, and calls `connectivity.setOnline()` from its own network monitor. Browser `online` / `offline` events are what `Connectivity.start()` listens to.

The service worker in `storeys/offline/worker.js` is cache-first for `.html`, `.js`, `.mjs`, and `.css` (the shell, templates, and precompiled bundles you list), in the cache of the client that asked. It does not cache API calls, and it does not apply one tab’s identity to another. That identity survives a worker restart; the page does not have to send it again before the first offline fetch from the same client. Register a script under the scope you need; `example/sw.js` imports the library worker and covers `/example/`. `registerCache({ script, urls, identity, namespace, timeout })` waits until the worker for that script URL, including `?namespace=`, is the active controller, then precaches. It rejects if that does not happen within `timeout` (ten seconds unless you pass another). `namespace` is optional and defaults to `default`. A wider scope than the script's directory needs a `Service-Worker-Allowed` response header.

```js
import { Connectivity } from './storeys/offline/connectivity.js';
import { OfflineData } from './storeys/offline/data.js';
import { IndexedDbStore } from './storeys/offline/store.js';
import { DataClient } from './storeys/data/client.js';
import { registerCache, shellForServiceWorker } from './storeys/offline/register.js';

const connectivity = new Connectivity().start();
const data = new OfflineData({
  identity: user.id,
  transport: new DataClient(),
  store: new IndexedDbStore(),
  connectivity,
  shell: shellForServiceWorker(),
}).start();
await registerCache({
  script: new URL('./sw.js', import.meta.url).href,
  identity: user.id,
  urls: [new URL('./index.html', import.meta.url).href],
});
```

`example/offline.html` is that wiring. `npm run test:offline` loads it in headless Chrome, drops the network, opens a cached receipt, queues a memo, restores the network, and checks that the memo reached the test server.

## Routes from Django

[django-storeys](https://github.com/storeys/django-storeys) is the 2016 Python 2 companion. It is out of scope here. The idea still holds: one URL conf, written for Django, exported for the client. A Django 6 exporter should walk the live resolver (`get_resolver().url_patterns`), keep an allow-list of views that are safe to run in the browser, and emit an ES module:

```js
export const appName = 'receipts';
export default [
  path('', list, 'list'),
  path('<int:pk>/', detail, 'detail'),
];
```

The client should load that generated module. A hand-written copy will drift.

`ROOT_HASHCONF` is the same kind of list (`path`, `re_path`, `include`, optional `appName`), but it is not a Django URL conf. It matches `location.hash`. The django-storeys port can keep emitting the module above for path routes. If it also grows a hash export, that file should be this same module shape, loaded by the client as `ROOT_HASHCONF`, rather than a second format.

## Tests

`npm test` runs `node --test` (resolver, handler, hash fragments, templates, data client, offline queue, redirect policy). `npm run test:browser` loads the example in headless Chrome, opens the receipt list, clicks Coffee, opens the `#note/1/` fragment, and goes back. `npm run test:offline` goes offline, opens a cached receipt, queues a write, and syncs it after reconnect.

## License

BSD, copyright 2015 BeeDesk, Inc. See `LICENSE`. The old `bower.json` said MIT; that file is gone, and it was wrong. vONE did not relicense.

## Not in vONE

- A jQTouch-style page stack. Partials are a hash route or a `data-target` selector. Motion is View Transitions.
- Conflict handling when a queued write is rejected. Replay stops on that item and leaves it in the queue. The server is the authority; the client does not merge.
- A Django route exporter. The shape is described above.
- Trust in the client. Permissions stay on the server.
