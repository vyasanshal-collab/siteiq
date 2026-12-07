// API client with an offline outbox. Entries made without signal are kept on the
// phone (IndexedDB) and sent automatically when the connection returns.

const DB_NAME = 'siteiq', STORE = 'outbox', CACHE = 'cache';
let dbp;
function idb() {
  if (!dbp) dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, 2);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE, { keyPath: 'client_id' });
      if (!d.objectStoreNames.contains(CACHE)) d.createObjectStore(CACHE, { keyPath: 'url' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await idb();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode); const s = t.objectStore(store);
    const req = fn(s);
    t.oncomplete = () => resolve(req && req.result);
    t.onerror = () => reject(t.error);
  });
}

export class ApiError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

const listeners = new Set();
export function onOutboxChange(fn) { listeners.add(fn); }
async function notify() { const n = await outboxCount(); listeners.forEach(f => f(n)); }

export async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch (e) {
    if (method === 'GET') {
      const c = await tx(CACHE, 'readonly', s => s.get(url)).catch(() => null);
      if (c) return { ...c.data, _offline: true, _cachedAt: c.at };
    }
    throw new ApiError(0, 'No internet connection.', 'offline');
  }
  let data = null;
  try { data = await res.json(); } catch (_) { data = null; }
  if (!res.ok) {
    if (res.status === 401 && !url.endsWith('/api/login')) window.dispatchEvent(new CustomEvent('siteiq:logout'));
    // Rejected check-ins come back with details; pass them on.
    const err = new ApiError(res.status, (data && data.error) || (data && data.message) || 'Something went wrong.', data && data.code);
    err.data = data;
    throw err;
  }
  if (method === 'GET' && data) tx(CACHE, 'readwrite', s => s.put({ url, data, at: Date.now() })).catch(() => {});
  return data;
}

export const get = url => api('GET', url);
export const post = (url, body) => api('POST', url, body || {});
export const put = (url, body) => api('PUT', url, body || {});
export const patch = (url, body) => api('PATCH', url, body || {});

export function newClientId() {
  return (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
}

/**
 * Send an entry; if there is no connection, keep it in the outbox.
 * Returns {sent:true, data} or {queued:true}.
 */
export async function sendOrQueue(url, body, label) {
  body.client_id = body.client_id || newClientId();
  try {
    const data = await post(url, body);
    return { sent: true, data };
  } catch (e) {
    if (e.code !== 'offline') throw e;
    await tx(STORE, 'readwrite', s => s.put({ client_id: body.client_id, url, body, label, created: Date.now(), error: null }));
    notify();
    return { queued: true };
  }
}

export async function outboxCount() {
  try { return (await tx(STORE, 'readonly', s => s.count())) || 0; } catch (_) { return 0; }
}
export async function outboxList() {
  try { return (await tx(STORE, 'readonly', s => s.getAll())) || []; } catch (_) { return []; }
}
export async function outboxRemove(id) { await tx(STORE, 'readwrite', s => s.delete(id)); notify(); }

let flushing = false;
/** Send everything waiting in the outbox, oldest first. */
export async function flushOutbox() {
  if (flushing || !navigator.onLine) return { sent: 0, failed: 0 };
  flushing = true;
  let sent = 0, failed = 0;
  try {
    const items = (await outboxList()).sort((a, b) => a.created - b.created);
    for (const it of items) {
      try {
        await post(it.url, it.body);
        await tx(STORE, 'readwrite', s => s.delete(it.client_id)); sent++;
      } catch (e) {
        if (e.code === 'offline') break;
        // The server refused it (for example not enough stock): keep it with the reason so the person sees it.
        // A rejected face check-in was still recorded on the server; drop it from the outbox.
        if (e.status === 422 || (e.data && e.data.duplicate)) { await tx(STORE, 'readwrite', s => s.delete(it.client_id)); failed++; continue; }
        await tx(STORE, 'readwrite', s => s.put({ ...it, error: e.message }));
        failed++;
      }
    }
  } finally { flushing = false; notify(); }
  return { sent, failed };
}

window.addEventListener('online', () => flushOutbox());
