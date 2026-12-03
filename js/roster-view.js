// Private Notion roster snapshots are served by the user's authenticated Google
// script. No personal records, source IDs, or credentials belong in this module.
import { callScript, cfg as syncCfg } from './sync.js';
import { prefs } from './state.js';
import { icon } from './icons.js';
import { esc } from './util.js';
import { todayStr, addDays, dow, daysBetween, fmtLong, fmtShort } from './tz.js';

const CACHE_KEY = 'notionRosterCacheV1';
const REFRESH_AFTER = 6 * 60 * 60 * 1000;
const MAX_ROWS = 2000;
const listeners = new Set();
let inFlight = null, requestSerial = 0;
const online = () => typeof navigator === 'undefined' || navigator.onLine !== false;
const text = value => typeof value === 'string' ? value : '';
const isoTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T12:00:00Z');
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}
function safeUrl(value) {
  try { const url = new URL(value); return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : ''; }
  catch { return ''; }
}

export function normalizeRosterSnapshot(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.days) || !Array.isArray(value.onCalls || [])) throw new Error('This file is not a roster snapshot.');
  if (value.days.length > MAX_ROWS || (value.onCalls || []).length > MAX_ROWS) throw new Error('This roster snapshot is too large.');
  const days = value.days.map(row => {
    if (!row || !validDate(row.date)) throw new Error('The roster contains an invalid date.');
    return { date: row.date, label: text(row.label), am: text(row.am), pm: text(row.pm), type: text(row.type), onCall: text(row.onCall), note: text(row.note), notionUrl: safeUrl(row.notionUrl), lastEditedAt: isoTime(row.lastEditedAt), verification: text(row.verification) };
  }).sort((a, b) => a.date.localeCompare(b.date));
  if (new Set(days.map(row => row.date)).size !== days.length) throw new Error('The roster has more than one row for the same date.');
  const calls = (value.onCalls || []).map(row => {
    if (!row || !validDate(row.date)) throw new Error('An on-call entry has an invalid date.');
    return { date: row.date, title: text(row.title), type: text(row.type), start: text(row.start), end: text(row.end), notes: text(row.notes), status: text(row.status), notionUrl: safeUrl(row.notionUrl), sourceUrl: safeUrl(row.sourceUrl), provisional: row.provisional === true, confirmedSwap: row.confirmedSwap === true, lastEditedAt: isoTime(row.lastEditedAt) };
  }).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  const source = value.source && typeof value.source === 'object' ? value.source : {};
  return {
    schemaVersion: 1, importedAt: isoTime(value.importedAt), sourceUpdatedAt: isoTime(value.sourceUpdatedAt), sourceVerifiedAt: isoTime(value.sourceVerifiedAt),
    source: { title: text(source.title) || 'Notion roster', databaseUrl: safeUrl(source.databaseUrl), remainingWeekBlockUrl: safeUrl(source.remainingWeekBlockUrl), onCallBlockUrl: safeUrl(source.onCallBlockUrl) },
    days, onCalls: calls,
  };
}

function readCache() {
  try {
    const saved = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (!saved) return null;
    return { snapshot: normalizeRosterSnapshot(saved.snapshot), fetchedAt: Number.isFinite(saved.fetchedAt) ? saved.fetchedAt : null, driveModifiedAt: isoTime(saved.driveModifiedAt) };
  } catch { return null; }
}
const cached = readCache();
export const rosterViewState = {
  snapshot: cached?.snapshot || null,
  fetchedAt: cached?.fetchedAt || null,
  driveModifiedAt: cached?.driveModifiedAt || null,
  status: cached ? 'cached' : 'idle', error: '', cacheError: '', running: false,
};
export function onRosterView(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { listeners.forEach(fn => fn(rosterViewState)); }
function saveSnapshot(snapshot, modifiedTime) {
  rosterViewState.snapshot = snapshot;
  rosterViewState.fetchedAt = Date.now();
  rosterViewState.driveModifiedAt = isoTime(modifiedTime);
  rosterViewState.cacheError = '';
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ snapshot, fetchedAt: rosterViewState.fetchedAt, driveModifiedAt: rosterViewState.driveModifiedAt })); }
  catch { rosterViewState.cacheError = 'Loaded, but this device could not save an offline copy.'; }
}

// Import accepts a parsed object, JSON string, or a File selected by the user.
// It updates only this device's roster cache; it does not write back to Notion.
export async function importRosterSnapshot(filedata) {
  let value = filedata;
  if (value && typeof value.text === 'function') {
    if (value.size > 2 * 1024 * 1024) throw new Error('Choose a roster JSON file smaller than 2 MB.');
    value = await value.text();
  }
  if (typeof value === 'string') value = JSON.parse(value);
  const snapshot = normalizeRosterSnapshot(value?.roster || value);
  requestSerial++;
  saveSnapshot(snapshot, null);
  rosterViewState.status = online() ? 'ready' : 'offline';
  rosterViewState.error = ''; rosterViewState.running = false;
  emit(); return snapshot;
}

export async function refreshNotionRoster({ force = false } = {}) {
  if (inFlight) return inFlight;
  if (!online()) { rosterViewState.status = 'offline'; rosterViewState.error = ''; emit(); return rosterViewState.snapshot; }
  if (!syncCfg().url) { rosterViewState.status = 'unconfigured'; rosterViewState.error = ''; emit(); return rosterViewState.snapshot; }
  const age = Date.now() - (rosterViewState.fetchedAt || 0);
  if (!force && rosterViewState.snapshot && age >= 0 && age < REFRESH_AFTER) {
    rosterViewState.status = 'cached'; rosterViewState.error = ''; emit();
    return rosterViewState.snapshot;
  }
  const token = ++requestSerial;
  rosterViewState.status = 'loading'; rosterViewState.running = true; rosterViewState.error = ''; emit();
  inFlight = (async () => {
    try {
      const result = await callScript('workspaceRoster', {}, { timeout: 45000 });
      if (token !== requestSerial) return rosterViewState.snapshot;
      if (!result.roster) { rosterViewState.status = 'unconfigured'; return rosterViewState.snapshot; }
      saveSnapshot(normalizeRosterSnapshot(result.roster), result.modifiedTime);
      rosterViewState.status = 'ready';
    } catch (error) {
      if (token === requestSerial) { rosterViewState.status = online() ? 'error' : 'offline'; rosterViewState.error = error?.message || 'Roster refresh failed.'; }
    } finally {
      inFlight = null;
      if (token === requestSerial) { rosterViewState.running = false; emit(); }
    }
    return rosterViewState.snapshot;
  })();
  return inFlight;
}

export function remainingRosterDays(today) {
  if (!validDate(today)) return [];
  const untilSunday = (7 - dow(today)) % 7;
  return Array.from({ length: untilSunday + 1 }, (_, index) => addDays(today, index));
}
export function upcomingRosterCalls(snapshot, today) {
  const seen = new Set();
  return (snapshot?.onCalls || []).filter(call => call.date >= today && !/^(done|completed|cancelled|canceled)$/i.test(call.status || '')).sort((a, b) => (a.date + (a.start || '')).localeCompare(b.date + (b.start || ''))).filter(call => {
    const key = [call.date, call.type || call.title, call.start || '', call.end || ''].join('|');
    if (seen.has(key)) return false; seen.add(key); return true;
  }).slice(0, 2);
}
export function formatRosterTime(value) {
  const match = text(value).trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (!match) return '';
  let hour = +match[1]; const minute = +(match[2] || 0), period = match[3]?.toLowerCase();
  if (minute > 59 || (period ? hour < 1 || hour > 12 : hour > 23)) return '';
  if (period) hour = hour % 12 + (period === 'pm' ? 12 : 0);
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'am' : 'pm'}`;
}

function updatedLabel(snapshot) {
  const updates = [snapshot.sourceUpdatedAt, ...snapshot.days.map(row => row.lastEditedAt), ...snapshot.onCalls.map(row => row.lastEditedAt)].filter(Boolean).sort();
  return updates.at(-1) || null;
}
function timestamp(value, tz) {
  if (!value) return '';
  try { return new Intl.DateTimeFormat('en-NZ', { timeZone: tz, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(value)).replace(/a\.m\./gi, 'am').replace(/p\.m\./gi, 'pm'); }
  catch { return ''; }
}
function externalLink(url, label, className = '') {
  return url ? `<a href="${esc(url)}" class="${className}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>` : '';
}
function dayMarkup(date, row, today) {
  const missing = !row;
  const title = date === today ? fmtLong(date) : fmtShort(date);
  return `<article class="roster-day${date === today ? ' is-today' : ''}${missing ? ' is-missing' : ''}">
    <div class="roster-day-head"><h3>${esc(title)}</h3>${row?.onCall ? `<span class="roster-badge">${esc(row.onCall)}</span>` : ''}${row?.notionUrl ? externalLink(row.notionUrl, 'Open day', 'roster-source-link') : ''}</div>
    ${missing ? '<p class="roster-empty">Not populated</p>' : `<div class="roster-duty"><span class="roster-duty-label">AM</span><span class="roster-duty-text">${esc(row.am || 'Not recorded')}</span></div><div class="roster-duty"><span class="roster-duty-label">PM</span><span class="roster-duty-text">${esc(row.pm || 'Not recorded')}</span></div>${row.note ? `<details class="roster-day-note"><summary>Details</summary><p>${esc(row.note)}</p></details>` : ''}`}
  </article>`;
}
function callMarkup(call, today) {
  const count = daysBetween(today, call.date);
  const starts = formatRosterTime(call.start), ends = formatRosterTime(call.end);
  const time = starts && ends ? `${starts}–${ends}` : starts || ends || 'Hours not recorded';
  const badge = call.provisional ? '<span class="roster-badge is-provisional">Provisional</span>' : call.confirmedSwap ? '<span class="roster-badge">Confirmed swap</span>' : '';
  return `<article class="roster-call"><div class="roster-day-head"><h3>${esc(fmtLong(call.date))}</h3>${badge}<span class="roster-countdown">${count === 0 ? 'Today' : count === 1 ? 'Tomorrow' : count + ' days'}</span></div><div class="roster-duty"><span class="roster-duty-text">${esc(call.type || call.title || 'On-call')}</span><span class="roster-call-time">${esc(time)}</span></div>${externalLink(call.notionUrl || call.sourceUrl, 'Open source', 'roster-source-link')}${call.notes ? `<details class="roster-day-note"><summary>Details</summary><p>${esc(call.notes)}</p></details>` : ''}</article>`;
}

export function renderRosterView() {
  const { snapshot, status, error, cacheError, running } = rosterViewState;
  const timezone = prefs().tz;
  const today = todayStr(timezone);
  const dates = remainingRosterDays(today);
  const byDate = new Map((snapshot?.days || []).map(row => [row.date, row]));
  const next = upcomingRosterCalls(snapshot, today);
  const sourceUrl = snapshot?.source.databaseUrl || snapshot?.source.remainingWeekBlockUrl;
  const isOffline = !online() || status === 'offline';
  let statusText = isOffline ? (snapshot ? 'Offline · showing saved roster' : 'Offline · connect to load your roster') : running ? 'Refreshing…' : status === 'error' ? (snapshot ? 'Refresh failed · showing saved roster' : 'Could not load the roster') : status === 'unconfigured' ? (snapshot ? 'Showing saved roster · connection needs setup' : 'Connect your roster in Settings') : snapshot ? 'From Notion' : 'No roster loaded';
  const refreshDisabled = running || isOffline;
  let html = `<section class="roster-view"><header class="roster-header"><h1 class="lt">${icon('cal')}Roster</h1><div class="roster-actions">${externalLink(sourceUrl, 'Open Notion')}<button class="btn sec" data-act="refreshnotionroster"${refreshDisabled ? ' disabled' : ''}>${icon('sync')}<span>${running ? 'Refreshing…' : 'Refresh'}</span></button></div></header><p class="roster-status" role="status"${error ? ` title="${esc(error)}"` : ''}>${esc(statusText)}</p>`;
  if (!snapshot) return html + `<div class="roster-empty">${status === 'unconfigured' ? '<a href="#/settings">Open Settings</a>' : running ? 'Loading your saved roster…' : 'Use Refresh to load your saved Notion roster.'}</div></section>`;
  html += `<section class="roster-section"><h2 class="roster-section-title">Today</h2>${dayMarkup(today, byDate.get(today), today)}</section>`;
  if (dates.length > 1) html += `<section class="roster-section"><h2 class="roster-section-title">Rest of this week</h2><div class="roster-days">${dates.slice(1).map(date => dayMarkup(date, byDate.get(date), today)).join('')}</div></section>`;
  html += `<section class="roster-section"><h2 class="roster-section-title">Next on-call</h2><div class="roster-oncalls">${next.map(call => callMarkup(call, today)).join('') || '<p class="roster-empty">No upcoming on-call recorded</p>'}</div>${next.length === 1 ? '<p class="roster-empty">No further on-call recorded</p>' : ''}</section>`;
  const imported = timestamp(snapshot.importedAt, timezone), updated = timestamp(updatedLabel(snapshot), timezone), checked = timestamp(snapshot.sourceVerifiedAt, timezone);
  const freshness = [imported ? `Imported ${imported}` : 'Import date unavailable', updated ? `Latest record update ${updated}` : '', checked ? `Source checked ${checked}` : 'Source verification not recorded'].filter(Boolean);
  html += `<footer class="roster-freshness">${freshness.map(item => `<span>${esc(item)}</span>`).join('<span aria-hidden="true"> · </span>')}${cacheError ? `<p role="status">${esc(cacheError)}</p>` : ''}</footer></section>`;
  return html;
}
