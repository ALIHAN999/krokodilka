/**
 * WebSocket-клиент с обработкой сообщений по типам.
 */

export class Net {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.handlers = new Map();
    this.closedByUs = false;
    this.openPromise = null;
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
  }

  emit(type, data) {
    for (const fn of this.handlers.get(type) || []) {
      try { fn(data); } catch (e) { console.error('handler error', type, e); }
    }
  }

  connect() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return Promise.resolve(this.ws);
    if (this.openPromise) return this.openPromise;

    this.closedByUs = false;
    this.openPromise = new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        this.openPromise = null;
        fn(arg);
      };

      const ws = new WebSocket(this.url);
      this.ws = ws;

      ws.onopen = () => { done(resolve, ws); };
      ws.onerror = () => { done(reject, new Error('Не удалось подключиться к серверу')); };

      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (!msg || typeof msg.t !== 'string') return;
        this.emit(msg.t, msg);
        this.emit('*', msg);
      };

      ws.onclose = () => {
        this.openPromise = null;
        this.emit('_close', { byUs: this.closedByUs });
      };
    });
    return this.openPromise;
  }

  send(obj) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(obj));
      return true;
    } catch (e) {
      return false;
    }
  }

  close() {
    this.closedByUs = true;
    if (this.ws) { try { this.ws.close(); } catch (e) { /* пусто */ } }
    this.ws = null;
  }
}
