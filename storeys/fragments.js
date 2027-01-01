// Fragment refresh. A node with data-source and data-template is one occurrence
// of a record. data-depends lists extra sources that should refresh this
// occurrence. Dataset events name what changed. Storeys re-renders the smallest
// affected template with reconstructed context. The save handler does not name
// the views that need updating.

export class Fragments {
  constructor({ root, engine, contextFor, datasets = [] } = {}) {
    if (!root) throw new Error('Fragments needs a root document or element');
    this.root = root;
    this.engine = engine;
    this.contextFor = contextFor;
    this.datasets = datasets;
    this._releases = [];
    this._queue = new Map();
    this._scheduled = false;
    this._tail = Promise.resolve();
  }

  _enqueue(work) {
    const run = this._tail.then(work, work);
    this._tail = run.then(() => {}, () => {});
    return run;
  }

  _live(node) {
    if (!node || node.isConnected) return node;
    const occurrence = node.getAttribute?.('data-occurrence') || '';
    const source = node.getAttribute?.('data-source') || '';
    return this.scan().find((entry) => (
      entry.getAttribute('data-occurrence') === occurrence
      && entry.getAttribute('data-source') === source
    )) || null;
  }

  start() {
    this.stop();
    for (const dataset of this.datasets) {
      for (const type of ['added', 'updated', 'removed']) {
        this._releases.push(dataset.bind(type, (pk, record, event) => {
          this.invalidate(dataset.urlFor(pk), event);
          if (record?.receipt != null) this.invalidate(`/api/receipts/${record.receipt}/`, event);
          const membership = type === 'added' || type === 'removed'
            || (event?.previous && (event.previous.payee !== record?.payee || event.previous.month !== record?.month));
          if (membership) this.invalidate('/api/receipts/', event);
        }));
      }
    }
    return this;
  }

  stop() {
    for (const release of this._releases) release();
    this._releases = [];
    return this;
  }

  scan(root = this._document()) {
    return [...root.querySelectorAll('[data-source][data-template]')];
  }

  invalidate(source, event = null) {
    const key = String(source);
    const list = this._queue.get(key) || [];
    list.push(event);
    this._queue.set(key, list);
    if (this._scheduled) return;
    this._scheduled = true;
    queueMicrotask(() => this.flush());
  }

  flush() {
    return this._enqueue(async () => {
      this._scheduled = false;
      const sources = [...this._queue.keys()];
      this._queue.clear();
      const targets = this._targetsFor(sources);
      for (const node of targets) await this._refresh(node);
      return targets;
    });
  }

  refresh(node) {
    return this._enqueue(() => this._refresh(node));
  }

  async _refresh(node) {
    node = this._live(node);
    if (!node) return null;
    const view = this._document().defaultView;
    const active = this._document().activeElement;
    const caret = active && typeof active.selectionStart === 'number'
      ? { start: active.selectionStart, end: active.selectionEnd }
      : null;
    const scroll = view ? { x: view.scrollX, y: view.scrollY } : null;
    const activeKey = active ? this._controlKey(active) : null;
    const template = node.getAttribute('data-template');
    const context = await this.contextFor(node, this);
    const html = await this.engine.render(template, context);
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const incoming = parsed.body.firstElementChild;
    if (!incoming) return node;
    const drafts = this._captureDrafts(node);
    this._preserveDrafts(node, incoming);
    node.replaceWith(incoming);
    if (incoming.querySelector('[data-source][data-template]')) {
      for (const child of [...incoming.querySelectorAll('[data-source][data-template]')]) {
        if (child !== incoming) await this._refresh(child);
      }
    }
    this._restoreDrafts(incoming, drafts);
    if (activeKey) {
      const next = this._findControl(activeKey);
      if (next) {
        next.focus();
        if (caret && typeof next.setSelectionRange === 'function') {
          next.setSelectionRange(caret.start, caret.end);
        }
      }
    }
    if (view && scroll) view.scrollTo(scroll.x, scroll.y);
    return incoming;
  }

  _controlKey(control) {
    if (!control?.getAttribute) return null;
    return {
      occurrence: control.closest('[data-occurrence]')?.getAttribute('data-occurrence') || '',
      source: control.closest('[data-source]')?.getAttribute('data-source') || '',
      name: control.getAttribute('name') || control.id || '',
    };
  }

  _findControl(key) {
    const hosts = [...this._document().querySelectorAll('[data-occurrence]')];
    const host = hosts.find((entry) => entry.getAttribute('data-occurrence') === key.occurrence) || this._document();
    const scope = key.source ? `[data-source="${cssEscape(key.source)}"] ` : '';
    return host.querySelector(`${scope}[name="${cssEscape(key.name)}"]`)
      || host.querySelector(`[name="${cssEscape(key.name)}"]`)
      || (key.name ? this._document().getElementById(key.name) : null);
  }

  refreshAll() {
    return this._enqueue(async () => {
      for (const node of this.scan()) await this._refresh(node);
    });
  }

  occurrenceOf(node) {
    const host = node?.closest?.('[data-occurrence]') || node?.closest?.('[data-source][data-template]');
    if (!host) return null;
    return {
      occurrence: host.getAttribute('data-occurrence') || '',
      source: host.getAttribute('data-source') || '',
      node: host,
    };
  }

  _targetsFor(sources) {
    const hits = [];
    for (const node of this.scan()) {
      if (this._matches(node, sources)) hits.push(node);
    }
    return hits.filter((node) => !hits.some((other) => other !== node && other.contains(node)));
  }

  _matches(node, sources) {
    const own = node.getAttribute('data-source');
    if (sources.some((source) => sameUrl(own, source))) return true;
    const depends = String(node.getAttribute('data-depends') || '').split(/\s+/).filter(Boolean);
    return depends.some((dep) => sources.some((source) => sameUrl(dep, source)));
  }

  _captureDrafts(node) {
    return [...node.querySelectorAll('[data-draft] input, [data-draft] select, [data-draft] textarea')].map((control) => ({
      occurrence: control.closest('[data-occurrence]')?.getAttribute('data-occurrence') || '',
      source: control.closest('[data-source]')?.getAttribute('data-source') || '',
      name: control.getAttribute('name') || '',
      value: control.value,
      checked: control.checked,
    }));
  }

  _restoreDrafts(node, drafts) {
    for (const draft of drafts) {
      if (!draft.name) continue;
      const host = [...node.querySelectorAll('[data-occurrence]')].find((entry) => (
        entry.getAttribute('data-occurrence') === draft.occurrence
        && (!draft.source || entry.getAttribute('data-source') === draft.source || entry.querySelector(`[data-source="${cssEscape(draft.source)}"]`))
      )) || node;
      const scope = draft.source ? `[data-source="${cssEscape(draft.source)}"]` : '';
      const control = host.querySelector(`${scope} [name="${cssEscape(draft.name)}"]`.trim())
        || host.querySelector(`[name="${cssEscape(draft.name)}"]`);
      if (!control) continue;
      control.value = draft.value;
      if (draft.checked != null) control.checked = draft.checked;
    }
  }

  _preserveDrafts(current, incoming) {
    const dirty = current.querySelectorAll('[data-draft] input, [data-draft] select, [data-draft] textarea');
    for (const control of dirty) {
      const formId = control.getAttribute('form');
      const name = control.getAttribute('name');
      if (!name) continue;
      const source = control.closest?.('[data-source]')?.getAttribute('data-source');
      const scope = source ? `[data-source="${cssEscape(source)}"]` : '';
      const selector = formId
        ? `${scope} [form="${cssEscape(formId)}"][name="${cssEscape(name)}"], ${scope}[form="${cssEscape(formId)}"][name="${cssEscape(name)}"]`
        : `${scope} [name="${cssEscape(name)}"]`;
      const next = incoming.querySelector(selector.trim());
      if (!next) continue;
      next.value = control.value;
      if (control.checked != null) next.checked = control.checked;
    }
  }

  _document() {
    return this.root.nodeType === 9 ? this.root : this.root.ownerDocument;
  }
}

function sameUrl(left, right) {
  return String(left || '').replace(/\/?$/, '/') === String(right || '').replace(/\/?$/, '/');
}

function cssEscape(value) {
  if (globalThis.CSS?.escape) return CSS.escape(String(value));
  return String(value).replace(/"/g, '\\"');
}
