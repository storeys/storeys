// One resource on one client. Callers that share a client and a resource
// share this object, its confirmed cache, and its event stream.

export class Dataset {
  constructor(client, resource, { pkField = 'id' } = {}) {
    this.client = client;
    this.resource = resource;
    this.pkField = pkField;
    this._records = new Map();
    this._listeners = new Map();
  }

  async browse(filters = null) {
    const rows = await this.client._browse(this, filters);
    const list = [];
    for (const row of rows) {
      const pk = this._pkOf(row);
      this._records.set(String(pk), clone(row));
      if (!filters || matchFilters(row, filters)) list.push(clone(row));
    }
    return list;
  }

  async read(pk) {
    const key = String(pk);
    if (this._records.has(key)) return clone(this._records.get(key));
    const row = await this.client._read(this, pk);
    this._records.set(key, clone(row));
    return clone(row);
  }

  peek(pk) {
    const row = this._records.get(String(pk));
    return row ? clone(row) : null;
  }

  cached() {
    return [...this._records.values()].map(clone);
  }

  async create(data) {
    const row = await this.client._create(this, data);
    this._applyAdded(row, { batch: null });
    return clone(row);
  }

  async update(pk, data) {
    const previous = this.peek(pk);
    const row = await this.client._update(this, pk, data);
    this._applyUpdated(pk, row, previous, { batch: null });
    return clone(row);
  }

  async remove(pk) {
    const previous = this.peek(pk) || await this.read(pk);
    await this.client._remove(this, pk);
    this._applyRemoved(pk, previous, { batch: null });
    return clone(previous);
  }

  bind(type, fn) {
    if (typeof fn !== 'function') throw new TypeError('bind needs a function');
    const list = this._listeners.get(type) || [];
    list.push(fn);
    this._listeners.set(type, list);
    return () => this.unbind(type, fn);
  }

  unbind(type, fn) {
    const list = this._listeners.get(type);
    if (!list) return;
    this._listeners.set(type, list.filter((entry) => entry !== fn));
  }

  urlFor(pk = null) {
    return this.client._urlFor(this.resource, pk);
  }

  _pkOf(row) {
    if (row == null || row[this.pkField] == null) {
      throw new DatasetMissingPk(this.resource);
    }
    return row[this.pkField];
  }

  _applyAdded(row, event) {
    const pk = this._pkOf(row);
    this._records.set(String(pk), clone(row));
    this._emit('added', pk, clone(row), { ...event, type: 'added', previous: null });
  }

  _applyUpdated(pk, row, previous, event) {
    this._records.set(String(pk), clone(row));
    this._emit('updated', pk, clone(row), {
      ...event,
      type: 'updated',
      previous: previous ? clone(previous) : null,
    });
  }

  _applyRemoved(pk, previous, event) {
    this._records.delete(String(pk));
    this._emit('removed', pk, previous ? clone(previous) : null, {
      ...event,
      type: 'removed',
      previous: previous ? clone(previous) : null,
    });
  }

  _emit(type, pk, record, event) {
    for (const fn of this._listeners.get(type) || []) fn(pk, record, event);
    for (const fn of this._listeners.get('*') || []) fn(pk, record, event);
  }

  _emitError(error) {
    for (const fn of this._listeners.get('error') || []) fn(error);
  }
}

class DatasetMissingPk extends Error {
  constructor(resource) {
    super(`Record in ${resource} has no primary key`);
    this.name = 'DatasetMissingPk';
  }
}

function clone(value) {
  return value == null ? value : structuredClone(value);
}

function matchFilters(row, filters) {
  if (typeof filters === 'function') return filters(row);
  return Object.entries(filters).every(([key, value]) => row[key] === value);
}
