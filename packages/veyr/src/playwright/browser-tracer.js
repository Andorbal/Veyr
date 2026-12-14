// The browser-side call tracer, injected before any page script. A plain call
// stack, plus hold/resume so an async function is back on the stack when it
// continues after an await. Events go to the recorder through __veyrEmit as
// [id, label, parentId | 0, time].
(() => {
  if (globalThis.__veyrT) return;
  const stack = [];
  const resumed = new Set();
  let seq = 0;
  let buffer = [];
  let timer = null;
  const page = Math.random().toString(36).slice(2, 8);
  const now = () => performance.timeOrigin + performance.now();
  const top = () => (stack.length ? stack[stack.length - 1] : 0);
  const drop = (n) => {
    const i = stack.lastIndexOf(n);
    if (i >= 0) stack.splice(i, 1);
  };
  const flush = () => {
    timer = null;
    if (!buffer.length || typeof globalThis.__veyrEmit !== 'function') return;
    const batch = buffer;
    buffer = [];
    globalThis.__veyrEmit(batch);
  };
  const push = (label, parent) => {
    const n = ++seq;
    buffer.push([`${page}:${n}`, label, parent ? `${page}:${parent}` : 0, now()]);
    if (!timer) timer = setTimeout(flush, 0);
    return n;
  };
  globalThis.__veyrFlush = flush;
  globalThis.__veyrT = (label, fn) => {
    const n = push(label, top());
    stack.push(n);
    try {
      return fn(n);
    } finally {
      drop(n);
    }
  };
  globalThis.__veyrH = (n, value) => {
    if (resumed.has(n)) drop(n);
    return value;
  };
  globalThis.__veyrR = (n, value) => {
    stack.length = 0;
    resumed.add(n);
    stack.push(n);
    return value;
  };
  globalThis.__veyrE = (n) => {
    if (resumed.delete(n)) drop(n);
  };

  // Requests the page sends. A same-origin request also carries its id in a
  // header, so the server's recorder can pair the two exactly.
  const sameOrigin = (url) => {
    try {
      return new URL(url, location.href).origin === location.origin;
    } catch {
      return false;
    }
  };
  const realFetch = globalThis.fetch;
  if (realFetch) {
    globalThis.fetch = function (input, init) {
      try {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const method = (init && init.method) || (typeof input === 'object' && input.method) || 'GET';
        const n = push(`\u0001${method.toUpperCase()} ${new URL(url, location.href).href}`, top());
        if (sameOrigin(url) && (typeof input === 'string' || input instanceof URL)) {
          const headers = new Headers((init && init.headers) || undefined);
          headers.set('x-veyr-link', `${page}:${n}`);
          return realFetch.call(this, input, { ...init, headers });
        }
      } catch {
        /* never get in the way of the page's own request */
      }
      return realFetch.apply(this, arguments);
    };
  }
  const XHR = globalThis.XMLHttpRequest;
  if (XHR) {
    const open = XHR.prototype.open;
    const send = XHR.prototype.send;
    XHR.prototype.open = function (method, url) {
      this.__veyr = [String(method).toUpperCase(), String(url)];
      return open.apply(this, arguments);
    };
    XHR.prototype.send = function () {
      try {
        if (this.__veyr) {
          const [method, url] = this.__veyr;
          const n = push(`\u0001${method} ${new URL(url, location.href).href}`, top());
          if (sameOrigin(url)) this.setRequestHeader('x-veyr-link', `${page}:${n}`);
        }
      } catch {
        /* as above */
      }
      return send.apply(this, arguments);
    };
  }
  addEventListener('pagehide', flush);
})();
