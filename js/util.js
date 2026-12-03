// Small shared helpers. No dependencies.
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export function uid(prefix = '') {
  // Time-sortable, collision-resistant ID (ULID-like). Generated on the device so
  // offline creates and retries never produce two different IDs for one item.
  let t = Date.now(), s = '';
  for (let i = 0; i < 10; i++) { s = B32[t % 32] + s; t = Math.floor(t / 32); }
  const r = new Uint8Array(10); (globalThis.crypto || require('crypto').webcrypto).getRandomValues(r);
  for (const b of r) s += B32[b % 32];
  return prefix + s;
}
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const clone = (o) => o === undefined ? undefined : JSON.parse(JSON.stringify(o));
export function deepEqual(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
export function debounce(fn, ms) { let t; const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; d.flush = () => { clearTimeout(t); fn(); }; return d; }
export function similarity(a, b) {
  // Trigram similarity, used to stop duplicate checklist steps / tasks.
  const g = s => { s = ` ${String(s).toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim()} `; const r = new Set(); for (let i = 0; i < s.length - 2; i++) r.add(s.slice(i, i + 3)); return r; };
  const A = g(a), Bs = g(b); if (!A.size || !Bs.size) return 0;
  let n = 0; for (const x of A) if (Bs.has(x)) n++;
  return (2 * n) / (A.size + Bs.size);
}
export function extractJson(text) {
  // Models sometimes wrap JSON in prose or code fences; take the first balanced object.
  if (!text) return null;
  const s = String(text);
  try { return JSON.parse(s); } catch {}
  const start = s.indexOf('{'); if (start < 0) return null;
  let depth = 0, inStr = false, escp = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (escp) escp = false; else if (c === '\\') escp = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}') { depth--; if (depth === 0) { try { return JSON.parse(s.slice(start, i + 1)); } catch { return null; } } }
  }
  return null;
}
