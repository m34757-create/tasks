// Roster parsing. Works on the 2-D array of displayed cell values from a Google Sheet (or CSV).
// Supports two common layouts:
//  table: one row per shift with columns like Date | Start | End | Shift
//  grid:  one row per person, one column per date, cells contain shift codes or "0800-1630"
import { ymd, parseYmd, daysBetween, MON } from './tz.js';
export function parseCsv(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
export function parseDateCell(v, today) {
  if (v == null) return null; let s = String(v).trim(); if (!s) return null;
  let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return ymd(+m[1], +m[2], +m[3]);
  s = s.replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*[,.]?\s*/i, '');
  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})(?:[\/.\-](\d{2,4}))?$/); if (m) return withYear(+m[1], +m[2], m[3], today); // day first
  m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s\-\/]*([A-Za-z]{3,})\.?[\s\-\/,]*(\d{2,4})?$/);
  if (m) { const mo = monthIdx(m[2]); if (mo) return withYear(+m[1], mo, m[3], today); }
  m = s.match(/^([A-Za-z]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(\d{2,4})?$/);
  if (m) { const mo = monthIdx(m[1]); if (mo) return withYear(+m[2], mo, m[3], today); }
  return null;
}
const monthIdx = (t) => { const i = MON.findIndex(x => t.toLowerCase().startsWith(x.toLowerCase())); return i < 0 ? 0 : i + 1; };
function withYear(d, m, y, today) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  if (y) { y = +y; if (y < 100) y += 2000; return ymd(y, m, d); }
  const t = parseYmd(today); let best = null;
  for (const yy of [t.y - 1, t.y, t.y + 1]) { const c = ymd(yy, m, d); if (!best || Math.abs(daysBetween(today, c)) < Math.abs(daysBetween(today, best))) best = c; }
  return best;
}
export function parseTime(v) {
  if (v == null) return null; const s = String(v).trim().toLowerCase(); if (!s) return null;
  const m = s.match(/^(\d{1,2})(?:[:.h]?(\d{2}))?\s*(am|pm|a|p)?$/); if (!m) return null;
  let h = +m[1], mi = m[2] ? +m[2] : 0;
  if (!m[2] && !m[3] && m[1].length >= 3) return null;
  if (m[3]) { const pm = m[3][0] === 'p'; if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
  if (h > 24 || mi > 59) return null; if (h === 24) h = 0;
  return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
}
export function parseRange(v) {
  // "0800-1630", "08:00 – 16:30", "7am-3pm", "21:00 to 07:30"
  if (v == null) return null; const s = String(v).trim();
  const m = s.match(/(\d{1,2}(?:[:.h]?\d{2})?\s*(?:am|pm|a|p)?)\s*(?:-|–|—|to)\s*(\d{1,2}(?:[:.h]?\d{2})?\s*(?:am|pm|a|p)?)/i);
  if (!m) return null;
  const fix = (x) => { x = x.trim(); if (/^\d{3,4}$/.test(x)) x = x.padStart(4, '0').replace(/(\d\d)(\d\d)/, '$1:$2'); return parseTime(x); };
  const a = fix(m[1]), b = fix(m[2]); return a && b ? { start: a, end: b } : null;
}
export function parseCodes(text) {
  // "D=08:00-16:30, N=21:00-07:30, L=08:00-22:00, OFF=off"
  const map = {};
  for (const part of String(text || '').split(/[,;\n]+/)) {
    const m = part.match(/^\s*([^=:]+?)\s*[=:]\s*(.+)$/); if (!m) continue;
    const key = m[1].trim().toUpperCase(), val = m[2].trim();
    if (/^(off|none|-|leave|al)$/i.test(val)) map[key] = 'off'; else { const r = parseRange(val); if (r) map[key] = r; }
  }
  return map;
}
const HDR = {
  date: /^(date|day|shift date|roster date)$/i,
  start: /^(start|from|begin|start time|time in|on)$/i,
  end: /^(end|finish|to|end time|time out|off)$/i,
  title: /^(shift|duty|roster|type|code|role|ward|description|title|location)$/i,
  time: /^(time|hours|shift time)$/i,
  name: /^(name|staff|doctor|person|employee)$/i,
};
export function parseRoster(values, cfg, today) {
  const rows = (values || []).map(r => r.map(c => (c == null ? '' : String(c))));
  const codes = parseCodes(cfg.codes);
  const layout = cfg.layout && cfg.layout !== 'auto' ? cfg.layout : detectLayout(rows, cfg);
  const out = layout === 'grid' ? parseGrid(rows, cfg, codes, today) : parseTable(rows, cfg, codes, today);
  out.sort((a, b) => (a.date + (a.start || '')).localeCompare(b.date + (b.start || '')));
  return { layout, events: out };
}
function detectLayout(rows, cfg) {
  for (const r of rows.slice(0, 15)) if (r.some(c => HDR.date.test(c.trim()))) return 'table';
  return 'grid';
}
function shiftFrom(cellText, codes) {
  const t = cellText.trim(); if (!t) return null;
  const code = t.toUpperCase();
  if (codes[code] === 'off') return null;
  if (codes[code]) return { ...codes[code], title: t };
  const r = parseRange(t); if (r) return { ...r, title: t.replace(/\d.*$/, '').trim() || 'Shift' };
  if (/^(off|o|-|x|leave|al|sl|rdo)$/i.test(t)) return null;
  return { start: null, end: null, title: t, allDay: true };
}
function parseTable(rows, cfg, codes, today) {
  let h = rows.findIndex(r => r.some(c => HDR.date.test(c.trim()))); if (h < 0) return [];
  const hdr = rows[h].map(c => c.trim()); const col = (re) => hdr.findIndex(c => re.test(c));
  const ci = { date: col(HDR.date), start: col(HDR.start), end: col(HDR.end), title: col(HDR.title), time: col(HDR.time), name: col(HDR.name) };
  const me = (cfg.name || '').trim().toLowerCase(); const ev = [];
  for (const r of rows.slice(h + 1)) {
    if (ci.name >= 0 && me && !String(r[ci.name] || '').toLowerCase().includes(me)) continue;
    const date = parseDateCell(r[ci.date], today); if (!date) continue;
    let start = ci.start >= 0 ? parseTime(String(r[ci.start]).replace(/^(\d{3,4})$/, m => m.padStart(4, '0').replace(/(\d\d)(\d\d)/, '$1:$2'))) : null;
    let end = ci.end >= 0 ? parseTime(String(r[ci.end]).replace(/^(\d{3,4})$/, m => m.padStart(4, '0').replace(/(\d\d)(\d\d)/, '$1:$2'))) : null;
    let title = ci.title >= 0 ? String(r[ci.title]).trim() : '';
    if ((!start || !end) && ci.time >= 0) { const rr = parseRange(r[ci.time]); if (rr) ({ start, end } = rr); }
    if ((!start || !end) && title) { const s = shiftFrom(title, codes); if (!s) continue; start = start || s.start; end = end || s.end; }
    if (!start && !end && !title) continue;
    if (/^(off|leave)$/i.test(title)) continue;
    ev.push(mk(date, start, end, title || 'Shift'));
  }
  return ev;
}
function parseGrid(rows, cfg, codes, today) {
  const me = (cfg.name || '').trim().toLowerCase();
  // header row = the row with the most date-like cells
  let best = -1, bestN = 0;
  rows.slice(0, 30).forEach((r, i) => { const n = r.filter(c => parseDateCell(c, today)).length; if (n > bestN) { bestN = n; best = i; } });
  if (best < 0 || bestN < 2) return [];
  const dates = rows[best].map(c => parseDateCell(c, today));
  const targets = me ? rows.filter((r, i) => i !== best && r.some(c => c.trim().toLowerCase() === me || (me.length > 3 && c.toLowerCase().includes(me)))) : rows.slice(best + 1, best + 2);
  const ev = [];
  for (const r of targets) r.forEach((cell, j) => {
    const date = dates[j]; if (!date) return;
    if (me && cell.toLowerCase().includes(me)) return;
    const s = shiftFrom(cell, codes); if (!s) return;
    ev.push(mk(date, s.start, s.end, s.title || cell.trim()));
  });
  return ev;
}
function mk(date, start, end, title) { return { date, start: start || null, end: end || null, title, allDay: !start, overnight: !!(start && end && end <= start) }; }
