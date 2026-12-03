// Sync with your own Google Apps Script web app (free). Protocol:
//  POST {action:'sync', secret, since, changes:[{id, kind, baseRev, data}]}
//  -> {ok, rev, accepted:[{id, rev}], conflicts:[{id, rev, data}], records:[{id, rev, data}]}
// A change is accepted only if baseRev equals the server's current rev for that record.
// Otherwise the server returns its copy; we merge three ways and push again. Because record IDs
// are created on the device and accepts are version-checked, a retried request can never create
// a second copy or overwrite a newer edit.
import { store, all, applyRemote, strip } from './store.js';
import { merge3 } from './merge.js';
import { getMeta, setMeta } from './db.js';
import { clone, deepEqual } from './util.js';
export const syncState = { status: 'off', last: null, error: null, running: false, again: false };
const listeners = new Set(); export const onSync = (f) => listeners.add(f);
const extensions = new Set(); export const addSyncExtension = (fn) => { extensions.add(fn); return () => extensions.delete(fn); };
const emit = () => listeners.forEach(f => f(syncState));
export function cfg() { try { return JSON.parse(localStorage.getItem('sync') || '{}'); } catch { return {}; } }
export function setCfg(c) { localStorage.setItem('sync', JSON.stringify(c)); }
export async function callScript(action, payload = {}, { timeout = 60000 } = {}) {
  const c = cfg(); if (!c.url) throw new Error('Google script not connected (Settings › Sync).');
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeout);
  let res;
  try {
    // text/plain avoids a CORS preflight, which Apps Script cannot answer.
    res = await fetch(c.url, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action, secret: c.secret, ...payload }), signal: ctl.signal });
  } catch (e) { throw new Error(e.name === 'AbortError' ? 'Google script timed out' : 'Could not reach your Google script (offline?)'); }
  finally { clearTimeout(t); }
  const text = await res.text(); let j;
  try { j = JSON.parse(text); } catch { throw new Error(/<html/i.test(text) ? 'Google script returned a web page — check the deployment is “Anyone” and the URL ends in /exec' : 'Bad response from Google script'); }
  if (!j.ok) throw new Error(j.error || 'Google script error');
  return j;
}
export async function sync({ reason = '' } = {}) {
  const c = cfg(); if (!c.url) { syncState.status = 'off'; emit(); return; }
  if (!navigator.onLine) { syncState.status = 'offline'; emit(); return; }
  if (syncState.running) { syncState.again = true; return; }
  syncState.running = true; syncState.status = 'syncing'; emit();
  try {
    for (let round = 0; round < 5; round++) {
      syncState.again = false;
      const since = (await getMeta('lastRev')) || 0;
      const dirty = [...store.recs.values()].filter(r => r._dirty).slice(0, 150);
      const sent = new Map(dirty.map(r => [r.id, clone(strip(r))]));
      const res = await callScript('sync', { since, changes: dirty.map(r => ({ id: r.id, kind: r.kind, baseRev: r._baseRev || 0, data: sent.get(r.id) })), appUrl: location.origin + location.pathname });
      const upd = [];
      for (const a of res.accepted || []) {
        const cur = store.recs.get(a.id); if (!cur) continue; const s = sent.get(a.id);
        const unchanged = deepEqual(strip(cur), s);
        upd.push({ ...cur, _baseRev: a.rev, _base: s, _dirty: !unchanged });
      }
      let merged = 0;
      for (const cf of res.conflicts || []) {
        const cur = store.recs.get(cf.id); if (!cur) continue;
        const { merged: m } = merge3(cur._base, strip(cur), cf.data, { device: store.device });
        const same = deepEqual(strip(m), cf.data);
        upd.push({ ...m, _baseRev: cf.rev, _base: cf.data, _dirty: !same }); if (!same) merged++;
      }
      const handled = new Set([...(res.accepted || []), ...(res.conflicts || [])].map(x => x.id));
      for (const r of res.records || []) {
        if (handled.has(r.id)) continue;
        const cur = store.recs.get(r.id);
        if (!cur || !cur._dirty) upd.push({ ...r.data, _baseRev: r.rev, _base: r.data, _dirty: false });
        else { const { merged: m } = merge3(cur._base, strip(cur), r.data, { device: store.device }); upd.push({ ...m, _baseRev: r.rev, _base: r.data, _dirty: !deepEqual(strip(m), r.data) }); }
      }
      // Re-read current copies so edits made while the request was in flight are not lost.
      const final = upd.map(u => { const cur = store.recs.get(u.id); if (cur && sent.has(u.id) && !deepEqual(strip(cur), sent.get(u.id)) && !(res.conflicts || []).some(x => x.id === u.id)) return { ...cur, _baseRev: u._baseRev, _base: u._base, _dirty: true }; return u; });
      applyRemote(final);
      await setMeta('lastRev', res.rev);
      if (res.rejected?.length) throw new Error(res.rejected.map(r => r.error || 'A change was rejected').join('; '));
      const more = [...store.recs.values()].some(r => r._dirty);
      if (!more && !syncState.again) break;
      if (round === 4) break;
    }
    for (const extension of extensions) await extension();
    syncState.pending = [...store.recs.values()].filter(r => r._dirty).length;
    syncState.status = syncState.pending ? 'queued' : 'ok'; syncState.last = Date.now(); syncState.error = null;
    if (syncState.pending) syncState.again = true;
  } catch (e) { syncState.status = 'error'; syncState.error = e.message; }
  finally { syncState.running = false; emit(); if (syncState.again) setTimeout(() => sync(), 500); }
}
