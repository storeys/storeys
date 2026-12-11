// Online and offline. The browser fires `online` and `offline` on window.
// A desktop shell has no such events: call setOnline() from its own network monitor.
// Listeners on this object receive `online` and `offline`.

export class Connectivity extends EventTarget {
  constructor({ target = globalThis } = {}) {
    super();
    this.target = target;
    this._online = target.navigator?.onLine !== false;
    this.listening = false;
  }

  start() {
    if (this.listening) return this;
    this.listening = true;
    this.target.addEventListener?.('online', () => this.setOnline(true));
    this.target.addEventListener?.('offline', () => this.setOnline(false));
    return this;
  }

  setOnline(online) {
    const next = Boolean(online);
    if (next === this._online) return;
    this._online = next;
    this.dispatchEvent(new Event(next ? 'online' : 'offline'));
  }

  get online() {
    return this._online;
  }
}
