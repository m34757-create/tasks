/**
 * Tasks — free personal backend (Google Apps Script)
 * ---------------------------------------------------
 * Runs in YOUR Google account. Stores your tasks in a Google Sheet in your Drive, syncs your
 * devices, reads your roster sheet, forwards AI requests using keys kept in Script Properties
 * (never on your devices), emails reminders, and keeps a readable copy of your tasks that
 * ChatGPT can read through its Google Drive connection.
 *
 * Setup (once): paste this file into a new Apps Script project, run `setup`, approve access,
 * then Deploy › New deployment › Web app › Execute as: Me › Who has access: Anyone.
 * Copy the /exec URL and the secret printed in the log into the app (Settings › Sync).
 */
const VERSION = '1.3.0';
const P = PropertiesService.getScriptProperties();
const COLS = 13;                 // id, kind, rev, updatedAt, deleted, j1..j8
const CHUNK = 45000;             // Sheets allows 50,000 characters per cell
const MAX_JSON = CHUNK * 8;

function setup() {
  if (!P.getProperty('DB_ID')) {
    const ss = SpreadsheetApp.create('Tasks – database (do not edit)');
    const sh = ss.getSheets()[0]; sh.setName('records');
    sh.getRange(1, 1, 1, COLS).setValues([['id', 'kind', 'rev', 'updatedAt', 'deleted', 'j1', 'j2', 'j3', 'j4', 'j5', 'j6', 'j7', 'j8']]);
    sh.setFrozenRows(1);
    P.setProperty('DB_ID', ss.getId());
  }
  if (!P.getProperty('SECRET')) P.setProperty('SECRET', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  if (!P.getProperty('REV')) P.setProperty('REV', '0');
  ScriptApp.getProjectTriggers().forEach(t => { if (t.getHandlerFunction() === 'checkReminders') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('checkReminders').timeBased().everyMinutes(10).create();
  // Touch services once so the authorisation screen asks for everything up front.
  MailApp.getRemainingDailyQuota(); UrlFetchApp.getRequest('https://www.google.com');
  Logger.log('✅ Setup complete.');
  Logger.log('SECRET (paste into the app): ' + P.getProperty('SECRET'));
  Logger.log('Database sheet: ' + SpreadsheetApp.openById(P.getProperty('DB_ID')).getUrl());
}
function showSecret() { Logger.log(P.getProperty('SECRET')); }
function newSecret() { P.setProperty('SECRET', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '')); Logger.log('New SECRET: ' + P.getProperty('SECRET') + '  (all devices must be updated)'); }

function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function doGet() { return out({ ok: true, app: 'tasks-backend', version: VERSION, note: 'Use POST from the Tasks app.' }); }
function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    const secret = P.getProperty('SECRET');
    if (!secret || !req.secret || req.secret !== secret) { Utilities.sleep(800); return out({ ok: false, error: 'Wrong secret — check Settings › Sync.' }); }
    // Workspace actions share the existing secret check above.
    const workspaceResult = tasksWorkspaceAction_(req.action, req, true);
    if (workspaceResult) return out(workspaceResult);
    switch (req.action) {
      case 'ping': return out({ ok: true, version: VERSION, rev: Number(P.getProperty('REV') || 0), email: Session.getEffectiveUser().getEmail(), keys: keyList(), emailReminders: P.getProperty('EMAIL_REMINDERS') === 'true' });
      case 'sync': return out(syncAction(req));
      case 'roster': return out(rosterAction(req));
      case 'csv': return out(csvAction(req));
      case 'fetchSource': return out(fetchSourceAction(req));
      case 'ai': return out(aiAction(req));
      case 'setKey': return out(setKeyAction(req));
      case 'settings': if (typeof req.emailReminders === 'boolean') P.setProperty('EMAIL_REMINDERS', String(req.emailReminders)); return out({ ok: true, emailReminders: P.getProperty('EMAIL_REMINDERS') === 'true' });
      default: return out({ ok: false, error: 'Unknown action' });
    }
  } catch (err) { return out({ ok: false, error: String((err && err.message) || err) }); }
}

// ---------- storage ----------
function dbSheet() { const id = P.getProperty('DB_ID'); if (!id) throw new Error('Run setup() in the Apps Script editor first.'); return SpreadsheetApp.openById(id).getSheetByName('records'); }
function readAll(sh) { const n = sh.getLastRow() - 1; return n > 0 ? sh.getRange(2, 1, n, COLS).getValues() : []; }
// Every chunk starts with "~" so Sheets never treats it as a number or a formula.
function toRow(id, kind, rev, deleted, json) {
  const row = [id, kind, rev, new Date().toISOString(), !!deleted];
  for (let i = 0; i < 8; i++) { const part = json.slice(i * CHUNK, (i + 1) * CHUNK); row.push(part ? '~' + part : ''); }
  return row;
}
function rowData(r) { let s = ''; for (let i = 5; i < COLS; i++) { const v = String(r[i] || ''); if (v) s += v.slice(1); } try { return JSON.parse(s); } catch (e) { return null; } }

function syncAction(req) {
  const lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    const sh = dbSheet(); const vals = readAll(sh); const index = {};
    vals.forEach((r, i) => { index[String(r[0])] = i; });
    let rev = Number(P.getProperty('REV') || 0);
    const accepted = [], conflicts = [], rejected = [];
    (req.changes || []).forEach(ch => {
      if (!ch || typeof ch.id !== 'string' || !ch.data) return;
      const json = JSON.stringify(ch.data);
      if (json.length > MAX_JSON) { rejected.push({ id: ch.id, error: 'Item too large' }); return; }
      const i = index[ch.id];
      const curRev = i === undefined ? 0 : Number(vals[i][2]);
      // Version check: only accept a change made against the copy currently stored.
      if (i !== undefined && curRev !== Number(ch.baseRev || 0)) { conflicts.push({ id: ch.id, rev: curRev, data: rowData(vals[i]) }); return; }
      rev++;
      const row = toRow(ch.id, String(ch.kind || ''), rev, ch.data.deleted, json);
      if (i === undefined) { index[ch.id] = vals.length; vals.push(row); } else vals[i] = row;
      accepted.push({ id: ch.id, rev: rev });
    });
    if (accepted.length) {
      sh.getRange(2, 1, vals.length, COLS).setValues(vals);
      P.setProperty('REV', String(rev));
      if (req.appUrl) P.setProperty('APP_URL', String(req.appUrl));
    }
    const since = Number(req.since || 0);
    const records = vals.filter(r => Number(r[2]) > since).map(r => ({ id: String(r[0]), rev: Number(r[2]), data: rowData(r) })).filter(r => r.data);
    if (accepted.length) { try { writeReadableCopy(vals); } catch (e) { /* non-critical */ } }
    return { ok: true, rev: rev, accepted: accepted, conflicts: conflicts, rejected: rejected, records: records };
  } finally { lock.releaseLock(); }
}

// ---------- readable copy for ChatGPT (via its Google Drive connection) ----------
function writeReadableCopy(vals) {
  let id = P.getProperty('EXPORT_ID'); let ss;
  if (!id) { ss = SpreadsheetApp.create('Tasks – readable copy for ChatGPT'); P.setProperty('EXPORT_ID', ss.getId()); } else ss = SpreadsheetApp.openById(id);
  const sh = ss.getSheets()[0]; const app = P.getProperty('APP_URL') || '';
  const data = vals.map(rowData).filter(Boolean);
  const names = {}; data.forEach(d => { if (d.kind === 'project' || d.kind === 'area') names[d.id] = d.title; });
  const cutoff = Date.now() - 30 * 864e5;
  const rows = data.filter(d => d.kind === 'task' && !d.deleted && !d.trashedAt && (d.status === 'open' || (d.completedAt || 0) > cutoff)).map(d => {
    const c = d.container || {};
    const list = d.status !== 'open' ? d.status : d.start && d.start.kind === 'someday' ? 'Someday' : c.type === 'inbox' && (!d.start || d.start.kind === 'none') ? 'Inbox' : d.start && d.start.kind === 'date' ? 'Scheduled' : 'Anytime';
    const checklist = (d.checklist || []).map(x => (x.done ? '[x] ' : '[ ] ') + x.text).join('\n');
    return [app ? app + '#/t/' + d.id : d.id, d.title || '', list, names[c.id] || '', d.start && d.start.date || '', d.deadline || '', (d.tags || []).join(', '), checklist, String(d.note || '').slice(0, 3000), d.id, new Date(d.updatedAt || 0).toISOString()];
  });
  const header = ['Link', 'Title', 'List / status', 'Project or area', 'Start date', 'Deadline', 'Tags', 'Checklist', 'Note (first 3000 chars)', 'Task ID', 'Last updated (UTC)'];
  sh.clearContents();
  sh.getRange(1, 1, 1, header.length).setValues([header]);
  if (rows.length) sh.getRange(2, 1, rows.length, header.length).setValues(rows.map(r => r.map(v => (typeof v === 'string' && /^[=+\-@]/.test(v)) ? "'" + v : v)));
}

// ---------- roster ----------
function rosterAction(req) {
  if (!req.sheetUrl) throw new Error('No roster sheet URL set.');
  const ss = SpreadsheetApp.openByUrl(req.sheetUrl);
  const all = ss.getSheets(); const want = String(req.tab || '').trim();
  let sheets;
  if (!want) sheets = [all[0]];
  else if (want === '*') sheets = all.slice(0, 12);
  else sheets = want.split(',').map(n => ss.getSheetByName(n.trim())).filter(Boolean);
  if (!sheets.length) throw new Error('Tab not found. Tabs in this sheet: ' + all.map(s => s.getName()).join(', '));
  const tabs = sheets.map(sh => { const rows = Math.min(sh.getLastRow(), 600), cols = Math.min(sh.getLastColumn(), 80); return { name: sh.getName(), values: rows && cols ? sh.getRange(1, 1, rows, cols).getDisplayValues() : [] }; });
  return { ok: true, title: ss.getName(), tz: ss.getSpreadsheetTimeZone(), tabs: tabs, allTabs: all.map(s => s.getName()) };
}
function csvAction(req) {
  const url = String(req.url || '');
  if (url.indexOf('https://docs.google.com/') !== 0) throw new Error('Only Google Sheets CSV links are allowed.');
  const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
  return { ok: r.getResponseCode() === 200, status: r.getResponseCode(), text: r.getContentText(), error: r.getResponseCode() === 200 ? undefined : 'CSV link returned ' + r.getResponseCode() };
}

// ---------- fetch a source's text (Google Doc / Sheet in your Drive, or a public web page) ----------
function fetchSourceAction(req) {
  const url = String(req.url || '');
  if (!/^https:\/\//i.test(url)) throw new Error('Only https links can be fetched.');
  let title = '', text = '';
  if (/docs\.google\.com\/document\//.test(url)) { const doc = DocumentApp.openByUrl(url); title = doc.getName(); text = doc.getBody().getText(); }
  else if (/docs\.google\.com\/spreadsheets\//.test(url)) { const ss = SpreadsheetApp.openByUrl(url); title = ss.getName(); text = ss.getSheets().slice(0, 5).map(sh => '## ' + sh.getName() + '\n' + sh.getRange(1, 1, Math.min(sh.getLastRow(), 300) || 1, Math.min(sh.getLastColumn(), 30) || 1).getDisplayValues().map(r => r.join(' | ')).join('\n')).join('\n\n'); }
  else {
    const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
    if (r.getResponseCode() >= 400) throw new Error('That page returned ' + r.getResponseCode() + ' (it may need a login).');
    const html = r.getContentText().slice(0, 600000);
    const m = html.match(/<title[^>]*>([^<]*)<\/title>/i); title = m ? m[1].trim() : '';
    text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
  }
  return { ok: true, title: title.slice(0, 120), text: text.slice(0, 60000) };
}

// ---------- AI relay (keys stay here) ----------
const AI_HOSTS = ['https://generativelanguage.googleapis.com/', 'https://api.openai.com/', 'https://api.anthropic.com/', 'https://openrouter.ai/', 'https://api.groq.com/', 'https://api.deepseek.com/', 'https://api.mistral.ai/'];
function keyList() { return Object.keys(P.getProperties()).filter(k => k.indexOf('KEY_') === 0).map(k => k.slice(4).toLowerCase()); }
function setKeyAction(req) {
  const name = String(req.provider || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!name) throw new Error('Missing provider');
  if (req.key) P.setProperty('KEY_' + name, String(req.key)); else P.deleteProperty('KEY_' + name);
  return { ok: true, keys: keyList() };
}
function aiAction(req) {
  const r = req.req || {}; const url = String(r.url || '');
  const extra = String(P.getProperty('EXTRA_AI_URLS') || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!AI_HOSTS.concat(extra).some(h => url.indexOf(h) === 0)) throw new Error('That AI address is not allowed. Add it to the EXTRA_AI_URLS script property.');
  const provider = String(req.provider || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const key = P.getProperty('KEY_' + provider);
  const headers = {};
  Object.keys(r.headers || {}).forEach(h => { const l = h.toLowerCase(); if (['authorization', 'x-api-key', 'x-goog-api-key', 'content-type', 'anthropic-dangerous-direct-browser-access'].indexOf(l) < 0) headers[h] = r.headers[h]; });
  if (key) {
    if (provider === 'GEMINI') headers['x-goog-api-key'] = key;
    else if (provider === 'ANTHROPIC') headers['x-api-key'] = key;
    else headers['Authorization'] = 'Bearer ' + key;
  } else if (provider !== 'COMPATIBLE') throw new Error('No ' + provider.toLowerCase() + ' key saved in your Google script. Add it in Settings › AI.');
  const method = String(r.method || 'POST').toLowerCase();
  const opts = { method: method, headers: headers, muteHttpExceptions: true };
  if (method !== 'get') { opts.contentType = 'application/json'; opts.payload = typeof r.body === 'string' ? r.body : JSON.stringify(r.body || {}); }
  const res = UrlFetchApp.fetch(url, opts);
  return { ok: true, status: res.getResponseCode(), body: res.getContentText() };
}

// ---------- email reminders (runs every 10 minutes) ----------
function checkReminders() {
  if (P.getProperty('EMAIL_REMINDERS') !== 'true') return;
  const lock = LockService.getScriptLock(); if (!lock.tryLock(20000)) return;
  try {
    const sh = dbSheet(); const vals = readAll(sh); const now = Date.now(); let rev = Number(P.getProperty('REV') || 0); let changed = false;
    const me = Session.getEffectiveUser().getEmail(); const app = P.getProperty('APP_URL') || '';
    vals.forEach((r, i) => {
      if (r[1] !== 'task' || r[4] === true) return;
      const d = rowData(r); if (!d || d.trashedAt || d.status !== 'open' || !d.reminder || !d.reminder.at) return;
      const at = Number(d.reminder.at);
      if (at > now || at < now - 6 * 3600e3 || d.reminder.emailed === at) return;  // one email per reminder time
      const link = app ? app + '#/t/' + d.id : '';
      MailApp.sendEmail({ to: me, subject: '⏰ ' + d.title, body: (d.reminder.time || '') + ' reminder' + (d.deadline ? ' · deadline ' + d.deadline : '') + (link ? '\n\nOpen: ' + link : '') + (d.note ? '\n\n' + String(d.note).slice(0, 500) : '') });
      d.reminder.emailed = at; rev++; vals[i] = toRow(d.id, 'task', rev, false, JSON.stringify(d)); changed = true;
    });
    if (changed) { sh.getRange(2, 1, vals.length, COLS).setValues(vals); P.setProperty('REV', String(rev)); }
  } finally { lock.releaseLock(); }
}

