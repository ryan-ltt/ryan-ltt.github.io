// The saved game (player's report 2026-12-24: nights cut short). It was in localStorage, which holds 5 MB for every page
// of the site together; full, each save threw and stopped whatever was saving. It is in IndexedDB now, read whole
// before the game starts and kept here, so reading and saving are immediate like localStorage's. What is saved in one go is written in
// one transaction: a night's saves all land, or none do.
//
// Settings and the map key's state stay in localStorage: index.html needs the theme before anything draws.

const KEEP = new Set(['citydev.settings.v1', 'citydev.legend.open']);
const isGame = (k) => k.startsWith('citydev.') && !KEEP.has(k);

const kept = new Map();
let open = false; // (never in the workers or the pipeline's scripts: nothing kept there)
let db = null;
let dirty = new Map(); // key -> value to write, or null to delete
let timer = 0;
let closing = false;

const done = (t) => new Promise((res, rej) => { t.oncomplete = () => res(); t.onerror = t.onabort = () => rej(t.error); });
function flush() {
  clearTimeout(timer);
  timer = 0;
  if (!dirty.size) return Promise.resolve(true);
  const batch = dirty;
  dirty = new Map();
  const failed = (e) => {
    for (const [k, v] of batch) if (!dirty.has(k)) dirty.set(k, v); // (tried again with the next save)
    console.warn('Could not save the game', e);
    store.onFail?.(e);
    return false;
  };
  try {
    if (!db) { // (no database, as in some private windows)
      for (const [k, v] of batch) if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v);
      return Promise.resolve(true);
    }
    const t = db.transaction('kv', 'readwrite');
    const s = t.objectStore('kv');
    for (const [k, v] of batch) if (v === null) s.delete(k); else s.put(v, k);
    const end = done(t).then(() => true, failed);
    t.commit?.();
    return end;
  } catch (e) {
    return Promise.resolve(failed(e));
  }
}
function put(k, v) {
  if (v === null) kept.delete(k); else kept.set(k, v);
  if (!open) return;
  dirty.set(k, v);
  if (closing) flush();
  else timer ||= setTimeout(flush, 0);
}

export const store = {
  getItem: (k) => kept.get(k) ?? null,
  setItem: (k, v) => put(k, String(v)),
  removeItem: (k) => put(k, null),
  keys: () => [...kept.keys()],
  flush,
  onFail: null, // a save that didn't work: (error)
};

// Reads the save: once, before the game is made (main.js).
export async function openStore() {
  if (open) return;
  db = await new Promise((res) => {
    try {
      const r = indexedDB.open('citydev-save', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch { res(null); }
  });
  if (db) {
    try {
      const s = db.transaction('kv').objectStore('kv');
      const [keys, values] = await Promise.all([s.getAllKeys(), s.getAll()].map((q) => new Promise((res, rej) => { q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); })));
      keys.forEach((k, i) => kept.set(k, values[i]));
    } catch (e) {
      console.warn('Could not read the saved game', e);
      db = null;
    }
  }
  open = true;
  // A game still in localStorage moves over, and frees its room there once it is safely across.
  const old = Object.keys(localStorage).filter(isGame);
  for (const k of old) kept.set(k, localStorage.getItem(k));
  if (db && old.length) {
    for (const k of old) dirty.set(k, kept.get(k));
    if (await flush()) for (const k of old) localStorage.removeItem(k);
  }
  addEventListener('pagehide', () => { closing = true; flush(); });
  addEventListener('pageshow', () => { closing = false; });
}
