// Resolve a path to a view and reverse a name back to a path.
// Patterns are tried in order. include() consumes the matched prefix and passes
// the remainder on. Named groups become kwargs; a pattern with only positional
// groups yields args. path() converters (<int:pk>, <slug:…>, <uuid:…>, <path:…>,
// and <name> meaning str) coerce values. Python's (?P<name>…) is rewritten to a
// native named group, so the old xregexp dependency is gone.
//
// reverse() is synchronous and needs load() first (Handler.start does that).
// It rebuilds a URL only when the pattern is literals plus named groups; a
// leftover quantifier or alternation raises NoReverseMatch.

const CONVERTERS = {
  int: { regex: '[0-9]+', toJs: Number, toUrl: String },
  str: { regex: '[^/]+', toJs: String, toUrl: String },
  slug: { regex: '[-a-zA-Z0-9_]+', toJs: String, toUrl: String },
  uuid: {
    regex: '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',
    toJs: String,
    toUrl: String,
  },
  path: { regex: '.+', toJs: String, toUrl: String },
};

export class Resolver404 extends Error {
  constructor(message) {
    super(message);
    this.name = 'Resolver404';
  }
}

export class NoReverseMatch extends Error {
  constructor(message) {
    super(message);
    this.name = 'NoReverseMatch';
  }
}

export class Resolver {
  constructor(urlpatterns, { converters = {} } = {}) {
    this.root = urlpatterns;
    this.converters = { ...CONVERTERS, ...converters };
    this.compiled = null;
    this._names = null;
  }

  async load() {
    if (!this.compiled) {
      this.compiled = await _compileList(this.root, this.converters);
      this._names = null;
    }
    return this;
  }

  async resolve(fullPath) {
    await this.load();
    return this.match(fullPath);
  }

  /** Synchronous match. `load()` must already have finished. Hash clicks use this. */
  match(fullPath) {
    if (!this.compiled) throw new Error('call await resolver.load() before match()');
    const found = _match(this.compiled, _normalizePath(fullPath));
    if (!found) throw new Resolver404(`No URL pattern matches "${fullPath}"`);
    return found;
  }

  reverse(name, kwargs = {}) {
    if (!this.compiled) throw new Error('call await resolver.load() before reverse()');
    const values = kwargs && typeof kwargs === 'object' ? kwargs : {};
    const candidates = this._byName().get(name) || [];
    let complex = null;
    for (const chain of candidates) {
      try {
        const url = _tryReverse(chain, values);
        if (url !== null) return url;
      } catch (err) {
        if (!(err instanceof NoReverseMatch)) throw err;
        complex = err;
      }
    }
    if (complex) throw complex;
    throw new NoReverseMatch(
      `Reverse for "${name}" with ${JSON.stringify(values)} not found (${candidates.length} pattern(s) tried)`,
    );
  }

  _byName() {
    if (!this._names) {
      this._names = new Map();
      _walk(this.compiled, [], (chain, node) => {
        const key = [...chain.map((entry) => entry.namespace).filter(Boolean), node.name].join(':');
        if (!this._names.has(key)) this._names.set(key, []);
        this._names.get(key).push([...chain, node]);
      });
    }
    return this._names;
  }
}

async function _compileList(patterns, converters) {
  const out = [];
  for (const entry of patterns) {
    const node = { ..._compilePattern(entry, converters), name: entry.name || null };
    if (entry.view && entry.view.include !== undefined) {
      const loaded = await _loadInclude(entry.view.include);
      node.namespace = entry.view.namespace || loaded.appName || null;
      node.appName = loaded.appName;
      node.children = await _compileList(loaded.patterns, converters);
    } else {
      node.view = entry.view;
    }
    out.push(node);
  }
  return out;
}

async function _loadInclude(target) {
  if (typeof target === 'string') {
    throw new TypeError(
      `include("${target}") got a module path. Pass a pattern list or include(() => import("${target}")).`,
    );
  }
  const loaded = typeof target === 'function' ? await target() : target;
  if (Array.isArray(loaded)) return { patterns: loaded, appName: null };
  const patterns = loaded?.default ?? loaded?.urlpatterns;
  if (!Array.isArray(patterns)) {
    throw new TypeError('include() must resolve to a pattern list or a module that default-exports one');
  }
  return { patterns, appName: loaded.appName || null };
}

function _compilePattern(entry, converters) {
  const isInclude = Boolean(entry.view && entry.view.include !== undefined);
  const source = entry.kind === 'path'
    ? _pathSource(entry.route, isInclude, converters)
    : { pattern: _pythonToJsRegex(entry.route), converters: {} };
  let regex;
  try {
    regex = new RegExp(source.pattern);
  } catch (err) {
    throw new Error(`Invalid pattern "${entry.route}": ${err.message}`);
  }
  return {
    regex,
    converters: source.converters,
    groups: _groupsOf(source.pattern),
    source: source.pattern,
  };
}

function _pathSource(route, isInclude, converters) {
  const used = {};
  let pattern = '^';
  let rest = route;
  for (const match of route.matchAll(/<(?:(\w+):)?(\w+)>/g)) {
    const [whole, conv = 'str', name] = match;
    const converter = converters[conv];
    if (!converter) throw new Error(`Unknown path converter "${conv}" in "${route}"`);
    const at = rest.indexOf(whole);
    pattern += _escapeRegex(rest.slice(0, at)) + `(?<${name}>${converter.regex})`;
    rest = rest.slice(at + whole.length);
    used[name] = converter;
  }
  pattern += _escapeRegex(rest) + (isInclude ? '' : '$');
  return { pattern, converters: used };
}

function _match(nodes, path) {
  for (const node of nodes) {
    const found = node.regex.exec(path);
    if (!found) continue;
    const kwargs = {};
    for (const [key, value] of Object.entries(found.groups || {})) {
      if (value !== undefined) {
        kwargs[key] = node.converters[key] ? node.converters[key].toJs(value) : value;
      }
    }
    const args = Object.keys(kwargs).length ? [] : found.slice(1).filter((value) => value !== undefined);
    if (node.children) {
      const sub = _match(node.children, path.slice(found.index + found[0].length));
      if (!sub) continue;
      const namespaces = [node.namespace, ...sub.namespaces].filter(Boolean);
      return {
        ...sub,
        kwargs: { ...kwargs, ...sub.kwargs },
        args: [...args, ...sub.args],
        namespaces,
        urlName: [...namespaces, sub.name].filter(Boolean).join(':'),
      };
    }
    const namespaces = [];
    return {
      view: node.view,
      kwargs,
      args,
      name: node.name,
      namespaces,
      urlName: node.name || '',
    };
  }
  return null;
}

function _walk(nodes, chain, visit) {
  for (const node of nodes) {
    if (node.children) _walk(node.children, [...chain, node], visit);
    else if (node.name) visit(chain, node);
  }
}

function _tryReverse(chain, kwargs) {
  let url = '/';
  const used = new Set();
  for (const node of chain) {
    const piece = _fill(node, kwargs, used);
    if (piece === null) return null;
    url += piece;
  }
  if (Object.keys(kwargs).some((key) => !used.has(key))) return null;
  return url;
}

function _fill(node, kwargs, used) {
  let source = node.source;
  for (const group of [...node.groups].reverse()) {
    if (!group.name) continue;
    if (!(group.name in kwargs)) return null;
    const converter = node.converters[group.name];
    const value = converter ? converter.toUrl(kwargs[group.name]) : String(kwargs[group.name]);
    if (!new RegExp(`^(?:${group.body})$`).test(value)) return null;
    used.add(group.name);
    const encoded = encodeURIComponent(value).replace(/%40/g, '@').replace(/%2F/g, '/');
    source = source.slice(0, group.start) + encoded + source.slice(group.end);
  }
  source = source.replace(/^\^/, '').replace(/\$$/, '');
  if (/(^|[^\\])[()[\]*+?{}|]/.test(source)) {
    throw new NoReverseMatch(`Can't reverse a regex this complex: ${node.source}`);
  }
  return source.replace(/\\(.)/g, '$1');
}

function _groupsOf(source) {
  const groups = [];
  const stack = [];
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === '\\') {
      i += 1;
      continue;
    }
    if (inClass) {
      if (char === ']') inClass = false;
      continue;
    }
    if (char === '[') {
      inClass = true;
      continue;
    }
    if (char === '(') {
      const named = /^\(\?<([A-Za-z_$][\w$]*)>/.exec(source.slice(i));
      const capturing = named || source[i + 1] !== '?';
      stack.push({
        start: i,
        name: named && named[1],
        bodyStart: i + (named ? named[0].length : 1),
        capturing,
      });
    } else if (char === ')') {
      const group = stack.pop();
      if (group && group.capturing) {
        groups.push({
          name: group.name,
          start: group.start,
          end: i + 1,
          body: source.slice(group.bodyStart, i),
        });
      }
    }
  }
  return groups.filter((group) => !groups.some((other) => (
    other !== group && other.name && other.start < group.start && group.end <= other.end
  )));
}

function _pythonToJsRegex(source) {
  return source.replace(/\(\?P<(\w+)>/g, '(?<$1>').replace(/\(\?P=(\w+)\)/g, '\\k<$1>');
}

function _escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function _normalizePath(path) {
  return String(path).split('?')[0].split('#')[0].replace(/^\/+/, '');
}
