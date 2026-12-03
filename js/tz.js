// Time-zone helpers. Dates ('YYYY-MM-DD') are calendar dates and never shift between zones.
// Only "what day is today" and reminder instants depend on the zone.
export const deviceTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const fmtCache = new Map();
function parts(ms, tz) {
  let f = fmtCache.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); fmtCache.set(tz, f); }
  const o = {}; for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, s: +o.second };
}
export function todayStr(tz, now = Date.now()) { const p = parts(now, tz); return ymd(p.y, p.m, p.d); }
export function nowHM(tz, now = Date.now()) { const p = parts(now, tz); return `${String(p.h).padStart(2, '0')}:${String(p.mi).padStart(2, '0')}`; }
export const ymd = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
export function parseYmd(s) { const [y, m, d] = s.split('-').map(Number); return { y, m, d }; }
export function addDays(s, n) { const { y, m, d } = parseYmd(s); const t = new Date(Date.UTC(y, m - 1, d + n)); return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()); }
export function addMonths(s, n) {
  const { y, m, d } = parseYmd(s); const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, Math.min(d, last));
}
export function dow(s) { const { y, m, d } = parseYmd(s); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); } // 0=Sun
export function daysBetween(a, b) { const A = parseYmd(a), B = parseYmd(b); return Math.round((Date.UTC(B.y, B.m - 1, B.d) - Date.UTC(A.y, A.m - 1, A.d)) / 864e5); }
function offsetMs(ms, tz) { const p = parts(ms, tz); return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000; }
// Wall-clock time in a zone -> UTC instant (same rule as Temporal "compatible"):
// a repeated time (DST ends) resolves to the first occurrence; a skipped time (DST starts)
// moves forward by the size of the gap (02:30 -> 03:30).
export function zonedToUtc(dateStr, hm, tz) {
  const { y, m, d } = parseYmd(dateStr); const [h, mi] = (hm || '00:00').split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const offBefore = offsetMs(guess - 864e5, tz), offAfter = offsetMs(guess + 864e5, tz);
  const cands = [...new Set([guess - offBefore, guess - offAfter])].filter(t => { const p = parts(t, tz); return p.h === h && p.mi === mi && ymd(p.y, p.m, p.d) === dateStr; });
  if (cands.length) return Math.min(...cands);
  return guess - offBefore; // gap: use the pre-transition offset
}
export function fmtTime(ms, tz) { const p = parts(ms, tz); return `${String(p.h).padStart(2, '0')}:${String(p.mi).padStart(2, '0')}`; }
export function dateInTz(ms, tz) { const p = parts(ms, tz); return ymd(p.y, p.m, p.d); }
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DOWL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export function fmtShort(s, today) {
  if (!s) return '';
  if (today) { const n = daysBetween(today, s); if (n === 0) return 'Today'; if (n === 1) return 'Tomorrow'; if (n === -1) return 'Yesterday'; if (n > 1 && n < 7) return DOW[dow(s)]; }
  const { y, m, d } = parseYmd(s); const ty = today ? parseYmd(today).y : y;
  return `${DOW[dow(s)]} ${d} ${MON[m - 1]}${y !== ty ? ' ' + y : ''}`;
}
export function fmtLong(s) { const { y, m, d } = parseYmd(s); return `${DOWL[dow(s)]} ${d} ${['January','February','March','April','May','June','July','August','September','October','November','December'][m - 1]} ${y}`; }
export { MON, DOW, DOWL };
// Natural-language date input: today, tomorrow, mon..sun, "next fri", "in 3 days", "14 dec", "14/12", "2026-12-14", "+2w".
export function parseDateInput(input, today) {
  const s = String(input || '').trim().toLowerCase(); if (!s) return null;
  if (/^(tod|today|now)$/.test(s)) return today;
  if (/^(tom|tmr|tomorrow)/.test(s)) return addDays(today, 1);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  let m = s.match(/^(?:in\s+)?\+?(\d+)\s*(d|day|days|w|wk|week|weeks|m|mo|month|months)$/);
  if (m) { const n = +m[1], u = m[2][0]; return u === 'd' ? addDays(today, n) : u === 'w' ? addDays(today, 7 * n) : addMonths(today, n); }
  m = s.match(/^(next\s+)?(sun|mon|tue|wed|thu|fri|sat)[a-z]*$/);
  if (m) { const target = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(m[2]); let n = (target - dow(today) + 7) % 7; if (n === 0) n = 7; return addDays(today, n); }
  const mon = (t) => MON.findIndex(x => t.startsWith(x.toLowerCase()));
  m = s.match(/^(\d{1,2})\s*([a-z]{3,})\.?\s*(\d{2,4})?$/) || null;
  if (m && mon(m[2]) >= 0) return pickYear(+m[1], mon(m[2]) + 1, m[3], today);
  m = s.match(/^([a-z]{3,})\s*(\d{1,2})(?:,?\s*(\d{2,4}))?$/);
  if (m && mon(m[1]) >= 0) return pickYear(+m[2], mon(m[1]) + 1, m[3], today);
  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})(?:[\/.\-](\d{2,4}))?$/); // day first (NZ / Sri Lanka)
  if (m) return pickYear(+m[1], +m[2], m[3], today);
  return null;
}
function pickYear(d, m, y, today) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  if (y) { y = +y; if (y < 100) y += 2000; return ymd(y, m, d); }
  const t = parseYmd(today); let cand = ymd(t.y, m, d);
  if (daysBetween(today, cand) < -60) cand = ymd(t.y + 1, m, d);
  return cand;
}
