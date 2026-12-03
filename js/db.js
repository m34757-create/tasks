// Minimal IndexedDB key-value store (records + meta). Falls back to memory if IDB is unavailable.
const DB = 'tasks-db', VER = 1;
let dbp = null; const mem = { records: new Map(), meta: new Map(), files: new Map() };
function open() {
  if (dbp) return dbp;
  dbp = new Promise((res) => {
    if (!globalThis.indexedDB) return res(null);
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('records')) d.createObjectStore('records', { keyPath: 'id' }); if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta'); };
    r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); dbp = null; }; res(r.result); }; r.onerror = () => res(null);
  });
  return dbp;
}
function tx(store, mode, fn) {
  return open().then(d => new Promise((res, rej) => {
    if (!d) return res(fn(null));
    const t = d.transaction(store, mode); const s = t.objectStore(store); let out;
    Promise.resolve(fn(s)).then(v => out = v);
    t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  }));
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
export async function loadAll() { const d = await open(); if (!d) return [...mem.records.values()]; return tx('records', 'readonly', s => req(s.getAll())); }
export async function putMany(recs) { const d = await open(); if (!d) { recs.forEach(r => mem.records.set(r.id, r)); return; } return tx('records', 'readwrite', s => { recs.forEach(r => s.put(r)); }); }
export async function getMeta(k) { const d = await open(); if (!d) return mem.meta.get(k); return tx('meta', 'readonly', s => req(s.get(k))); }
export async function setMeta(k, v) { const d = await open(); if (!d) { mem.meta.set(k, v); return; } return tx('meta', 'readwrite', s => { s.put(v, k); }); }
// Blobs are kept out of the JSON record protocol. Use the existing meta store so
// the prior app can still open this v1 database after a code rollback.
export async function hasPersistentStorage() { return !!(await open()); }
export async function getLocalFile(id) { const d = await open(); if (!d) return mem.files.get(id); return tx('meta', 'readonly', s => req(s.get('local-file:' + id))); }
export async function putLocalFile(file) { const d = await open(); if (!d) { mem.files.set(file.id, file); return; } return tx('meta', 'readwrite', s => { s.put({ ...file, _tasksLocalFile: true }, 'local-file:' + file.id); }); }
export async function localFiles() { const d = await open(); if (!d) return [...mem.files.values()]; return (await tx('meta', 'readonly', s => req(s.getAll()))).filter(value => value?._tasksLocalFile); }
export async function wipe() { const d = await open(); if (d) { d.close(); dbp = null; await new Promise(r => { const q = indexedDB.deleteDatabase(DB); q.onsuccess = q.onerror = q.onblocked = () => r(); }); } mem.records.clear(); mem.meta.clear(); mem.files.clear(); }
