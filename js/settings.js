// Settings: sync (your Google script), AI provider, roster, time zone, data.
import { store, all, replaceAll } from './store.js';
import { ui, prefs, setPrefs, rosterCfg, setRosterCfg, rosterCache, setRosterCache } from './state.js';
import { icon } from './icons.js';
import { esc } from './util.js';
import { deviceTz, todayStr } from './tz.js';
import { cfg as syncCfg, setCfg as setSyncCfg, callScript, sync, syncState } from './sync.js';
import { aiCfg, setAiCfg, PROVIDERS, listModels, complete } from './ai.js';
import { parseRoster, parseCsv } from './roster.js';
import * as A from './actions.js';
import { render, toast, go } from './app.js';
import { wipe, getMeta, setMeta } from './db.js';
import { checklistDone } from './views.js';
import * as Notes from './drive-notes.js';
import { openTagManager } from './tags.js';
import { refreshNotionRoster } from './roster-view.js';
import { formatClockTime } from './task-title.js';
import { downloadSnapshot, manualBackupState, onManualBackup, backupEligibility, getLastSnapshot } from './manual-backup.js';

const $ = (s) => document.querySelector(s);
const status = { sync: null, ai: null, roster: null, models: null };
onManualBackup(() => { if (ui.route.view === 'settings') render(); });
const TZS = ['Pacific/Auckland', 'Asia/Colombo', 'Australia/Sydney', 'Australia/Melbourne', 'Asia/Singapore', 'Asia/Dubai', 'Europe/London', 'America/Los_Angeles', 'UTC'];
export function renderSettings() {
  const s = syncCfg(), a = aiCfg(), r = rosterCfg(), p = prefs(), w = Notes.workspaceConfig(); const rc = rosterCache();
  const backup = getLastSnapshot(), backupReady = backupEligibility(), backupProgress = manualBackupState;
  const backupTime = backup?.preparedAt ? new Date(backup.preparedAt).toLocaleString('en-NZ', { timeZone:p.tz, day:'numeric', month:'short', year:'numeric', hour:'numeric', minute:'2-digit', hour12:true }) : '';
  const workspaceUrl = /^https:\/\/drive\.google\.com\//.test(w.rootFolderUrl || '') ? w.rootFolderUrl : '';
  const st = (k) => status[k] ? `<div class="status ${status[k].ok ? 'ok' : 'bad'}">${esc(status[k].msg)}</div>` : '';
  const keyOnDevice = a.keys?.[a.provider];
  return `<h1 class="lt"><span style="color:var(--sec)">${icon('gear')}</span>Settings</h1>
  <h2>Appearance</h2>
  <div class="card appearance">
    <label>Display mode<select class="field" data-p="theme">${Object.entries({auto:'Match device',light:'Light',dark:'Dark'}).map(([value, label]) => `<option value="${value}" ${p.theme === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
    <fieldset class="palettes"><legend>Color palette</legend>${Object.entries({things:'Things Blue',sage:'Sage',sand:'Sandstone',coast:'Coastal blue',plum:'Dusty plum'}).map(([id,name]) => `<label data-palette="${id}"><input type="radio" name="palette" data-p="palette" value="${id}" ${(p.palette || 'things') === id ? 'checked' : ''}><span class="sample" aria-hidden="true"></span>${name}</label>`).join('')}</fieldset>
  </div>
  <h2>Tags</h2>
  <div class="card"><p>Add your own tags, or rename and remove existing ones.</p><button class="btn sec" data-a="managetags">${icon('tag')}Manage tags</button></div>
  <h2>Notes and files</h2>
  <p>Keep optional Markdown notes and attachments together in your private Tasks App folder. You can open and edit a note from any list, task or subtask.</p>
  <div class="card">
    <div class="workspace-status"><b>${workspaceUrl ? 'Drive folder connected' : 'Connect your Drive folder'}</b>${workspaceUrl ? `<a href="${esc(workspaceUrl)}" target="_blank" rel="noopener">Open Tasks App folder</a>` : ''}</div>
    <p class="hint">${Notes.noteState.pending ? esc(Notes.noteState.pending + ' note(s) waiting to sync. ') : ''}${esc(Notes.noteState.error || (navigator.onLine ? 'Changes save on this device and sync when connected.' : 'Offline · your edits stay on this device until you reconnect.'))}</p>
    <details ${workspaceUrl ? '' : 'open'}><summary class="hint">Folder and roster connection</summary><label>Tasks App Drive folder (link or ID)</label><input class="field" data-w="rootFolderId" value="${esc(w.rootFolderId || '')}" placeholder="Paste your folder link, or leave blank to create one"><label>Notion roster snapshot in Drive (optional link or ID)</label><input class="field" data-w="rosterFileId" value="${esc(w.rosterFileId || '')}" placeholder="The private roster JSON file"><div class="rowf" style="margin-top:10px"><button class="btn" data-a="saveworkspace">${workspaceUrl ? 'Save connection' : 'Connect folder'}</button></div></details>
    <div class="rowf" style="margin-top:10px"><button class="btn sec" data-a="workspacecheck">Refresh connection</button><button class="btn ghost" data-a="openroster">Open roster</button></div>${st('workspace')}
  </div>
  <h2>Backups</h2>
  <div class="card snapshot-backup">
    <b>A snapshot you can keep</b>
    <p>Download one ZIP with your current tasks, notes, attachments, roster and app code. Keep dated copies on your Mac or an external drive.</p>
    <button class="btn snapshot-download" data-a="downloadsnapshot" ${!backupReady.allowed || backupProgress.running ? 'disabled' : ''}>${icon('doc')}${backupProgress.running ? 'Preparing backup…' : 'Download backup ZIP'}</button>
    <div class="snapshot-status" role="status" aria-live="polite">
      ${backupProgress.running ? `<p>${esc(backupProgress.message || 'Preparing your snapshot…')}</p>${backupProgress.total ? `<progress class="snapshot-progress" max="${Math.max(1, Number(backupProgress.total) || 1)}" value="${Number(backupProgress.completed) || 0}" aria-label="Backup progress"></progress>` : ''}` : ''}
      ${!backupProgress.running && !backupReady.allowed ? `<p class="hint">${esc(backupReady.reason)}</p>` : ''}
      ${st('backup')}
    </div>
    ${backupTime ? `<p class="hint">Last ZIP prepared: <b>${esc(backupTime)}</b>. Check your browser downloads for ${esc(backup.filename || 'the snapshot ZIP')}.</p>` : ''}
    <p class="hint">Keep Tasks open until the download starts. Earlier ZIPs stay available if a file is later deleted from Drive.</p>
    <details class="snapshot-help"><summary>How to restore a backup</summary><p>Unzip a saved snapshot and open its README. Import its <b>tasks.json</b> using <b>Your data → Import JSON</b> below; notes and attachments are also included as files. Preserve your current data before restoring an older snapshot. Connection secrets and AI keys stay separate.</p></details>
  </div>
  <h2>Sync between your Mac and phone</h2>
  <p>Your task data syncs through your Google account. Use the same connection on your Mac and phone.</p>
  <div class="card">
    <label>Web app URL (ends in /exec)</label><input class="field" data-s="url" value="${esc(s.url || '')}" placeholder="https://script.google.com/macros/s/…/exec">
    <label>Secret (from the script’s log)</label><input class="field" data-s="secret" type="password" value="${esc(s.secret || '')}" autocomplete="off">
    <div class="rowf" style="margin-top:10px"><button class="btn" data-a="savesync">Save and test</button><button class="btn sec" data-a="syncnow">Sync now</button>${s.url ? `<span class="hint">Status: ${esc(syncState.status)}${syncState.last ? ' · last ' + new Date(syncState.last).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true }) : ''}${syncState.error ? ' · ' + esc(syncState.error) : ''}</span>` : ''}</div>${st('sync')}
    <label style="display:flex;gap:8px;align-items:center;margin-top:12px;color:var(--text)"><input type="checkbox" data-a="emailrem" ${p.emailReminders ? 'checked' : ''} ${s.url ? '' : 'disabled'}> Email me reminders (works even when the app is closed)</label>
  </div>
  <h2>AI</h2>
  <p><b>Ask AI</b> can add, edit, move, complete, and remove tasks using the provider and model selected below. Your requests apply directly, with Undo for each change. It also powers task suggestions, daily plans, and organizing tasks. Choose <b>Test AI</b> to check your connection. API usage is billed separately from ChatGPT subscriptions. With a ChatGPT subscription alone, use <b>Copy for ChatGPT</b> and <b>Paste ChatGPT’s reply</b> in a task. Don’t put patient-identifiable information in notes you send to AI.</p>
  <div class="card">
    <label>Provider</label><select class="field" data-ai="provider">${Object.entries(PROVIDERS).map(([k, v]) => `<option value="${k}" ${a.provider === k ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}</select>
    ${a.provider !== 'demo' ? `
    <label>Where the key lives</label><select class="field" data-ai="route"><option value="script" ${a.route === 'script' ? 'selected' : ''}>Via my Google script (recommended — key never stored on devices)</option><option value="direct" ${a.route === 'direct' ? 'selected' : ''}>Directly from this device (key saved in this browser only)</option></select>
    ${a.provider === 'openai' && a.route === 'direct' ? `<div class="hint" style="color:var(--warn)">Choose “Via my Google script” to keep your OpenAI key off this device.</div>` : ''}
    ${a.provider === 'compatible' ? `<label>Base URL (OpenAI-compatible)</label><input class="field" data-ai="baseUrl" value="${esc(a.baseUrl || '')}" placeholder="https://api.groq.com/openai/v1 or http://localhost:11434/v1">` : ''}
    <label>API key ${PROVIDERS[a.provider].keyUrl ? `· <a href="${PROVIDERS[a.provider].keyUrl}" target="_blank" rel="noopener">get one</a>` : ''}</label>
    <div class="rowf"><input class="field" data-ai="key" type="password" autocomplete="off" placeholder="${a.route === 'script' ? (status.keys?.includes(a.provider) ? 'Saved in your Google script ✓ (paste to replace)' : 'Paste key — it will be saved in your Google script') : keyOnDevice ? 'Saved on this device ✓ (paste to replace)' : 'Paste key'}" style="flex:1"><button class="btn sec" data-a="savekey">Save key</button>${(a.route === 'script' ? status.keys?.includes(a.provider) : keyOnDevice) ? `<button class="btn ghost" data-a="delkey" style="color:var(--red)">Remove</button>` : ''}</div>
    <label>Model</label>${status.modelList?.length ? `<select class="field" data-ai="model" aria-label="All loaded models"><option value="" disabled ${!status.modelList.includes(a.model) ? 'selected' : ''}>Choose from all ${status.modelList.length} loaded models</option>${status.modelList.map(m => `<option value="${esc(m)}" ${m === a.model ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>` : ''}<p class="hint">Load models to see the model IDs available to your API key, or enter an exact API model ID. Codex model labels such as “6.2 sol” may differ from API model IDs.</p><div class="rowf"><input class="field" data-ai="model" list="models" value="${esc(a.model || '')}" placeholder="${esc(PROVIDERS[a.provider].modelHint)}" style="flex:1"><datalist id="models">${(status.modelList || []).map(m => `<option value="${esc(m)}">`).join('')}</datalist><button class="btn sec" data-a="models">Load models</button></div>${st('models')}` : `<div class="hint" style="margin-top:6px">Demo mode returns canned answers so you can try the flow without a key.</div>`}
    <div class="rowf" style="margin-top:10px"><button class="btn ai" data-a="testai">Test AI</button></div>${st('ai')}
    <label style="display:flex;gap:8px;align-items:center;margin-top:12px;color:var(--text)"><input type="checkbox" data-a="autoplan" ${p.autoPlan ? 'checked' : ''}> Plan my day automatically when I first open Today (uses one AI request a day)</label>
  </div>
  <details class="legacy-roster"><summary>Optional direct Google Sheets roster</summary>
  <p class="hint">Use the Roster view for your Notion schedule. This optional additional connection can show a Google Sheets roster in Today and Upcoming.</p>
  <div class="card">
    <label>Roster Google Sheet link</label><input class="field" data-r="sheetUrl" value="${esc(r.sheetUrl || '')}" placeholder="https://docs.google.com/spreadsheets/d/…">
    <label>Tab name(s) — blank = first tab, * = all tabs, or “Week 49, Week 50”</label><input class="field" data-r="tab" value="${esc(r.tab || '')}">
    <label>Your name as it appears in the roster (for a grid with one row per person)</label><input class="field" data-r="name" value="${esc(r.name || '')}" placeholder="Enter your roster name or initials">
    <label>Shift codes (optional): CODE=start-end, separated by commas</label><input class="field" data-r="codes" value="${esc(r.codes || '')}" placeholder="D=08:00-16:30, N=21:00-07:30, LD=08:00-22:00, OFF=off">
    <label>Layout</label><select class="field" data-r="layout"><option value="auto" ${r.layout === 'auto' ? 'selected' : ''}>Detect automatically</option><option value="table" ${r.layout === 'table' ? 'selected' : ''}>Table: one row per shift (Date, Start, End, Shift)</option><option value="grid" ${r.layout === 'grid' ? 'selected' : ''}>Grid: dates across the top, one row per person</option></select>
    <div class="rowf" style="margin-top:10px"><button class="btn" data-a="saveroster">Save and load</button>${rc?.fetchedAt ? `<span class="hint">${rc.events?.length || 0} shifts · loaded ${new Date(rc.fetchedAt).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })} · layout: ${esc(rc.layout || '')}</span>` : ''}</div>${st('roster')}
    ${rc?.events?.length ? `<details style="margin-top:8px"><summary class="hint">Preview what was read</summary><div class="hint" style="font-family:ui-monospace,monospace;white-space:pre;overflow:auto;max-height:180px">${rc.events.slice(0, 40).map(e => `${e.date}  ${formatClockTime(e.start) || '—'}–${formatClockTime(e.end) || '—'}  ${esc(e.title)}`).join('\n')}</div></details>` : ''}
  </div>
  </details>
  <h2>Time zone</h2>
  <div class="card">
    <p>Today, “overdue” and reminders use your planning time zone. Deadlines are dates and never shift. This device is in <b>${esc(deviceTz())}</b>.</p>
    <label style="display:flex;gap:8px;align-items:center;color:var(--text)"><input type="checkbox" data-a="autotz" ${p.autoTz ? 'checked' : ''}> Follow my device when I travel (recommended)</label>
    <label>Planning time zone</label><select class="field" data-p="tz">${[...new Set([p.tz, deviceTz(), ...TZS])].map(z => `<option ${z === p.tz ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select>
  </div>
  <h2>Today and notifications</h2>
  <div class="card">

    <label style="display:flex;gap:8px;align-items:center;margin-top:10px;color:var(--text)"><input type="checkbox" data-a="groupToday" ${p.groupToday ? 'checked' : ''}> Group Today by project</label>
    <label style="display:flex;gap:8px;align-items:center;margin-top:10px;color:var(--text)"><input type="checkbox" data-a="notify" ${p.notify ? 'checked' : ''}> Show system notifications for reminders while the app is open ${'Notification' in window ? `(permission: ${Notification.permission})` : '(not supported here)'}</label>
  </div>
  <h2>Your data</h2>
  <div class="card">
    <p>${all().length} items on this device. Use the ZIP backup above for a full snapshot, or export the task data separately.</p>
    <div class="rowf"><button class="btn sec" data-a="export">${icon('doc')}Export JSON</button><button class="btn sec" data-a="exportmd">${icon('note')}Export Markdown</button><label class="btn sec" style="margin:0">${icon('arrow')}Import JSON<input type="file" accept=".json,application/json" data-a="import" hidden></label></div>
    <div class="rowf" style="margin-top:10px"><button class="btn ghost" data-a="signout" style="color:var(--red)">Remove all data from this device</button></div>
    <p class="hint" style="margin-top:6px">Removes tasks, keys and settings from this browser only. Your Google Sheet keeps everything.</p>
  </div>
  <p class="hint" style="margin:24px 0">Tasks · v1.4.0 · <button data-a="updateapp" class="note-control">Check for updates</button> · <a href="#" data-a="help">Keyboard shortcuts</a></p>`;
}
function val(sel) { return $(sel)?.value?.trim() ?? ''; }
document.addEventListener('change', async (e) => {
  const el = e.target; if (!el.closest('.set')) return;
  if (el.dataset.ai) { const a = aiCfg(); if (el.dataset.ai === 'key') return; a[el.dataset.ai] = el.value.trim(); if (el.dataset.ai === 'provider') { a.model = PROVIDERS[a.provider].defaultModel || ''; if (a.provider === 'openai') a.route = 'script'; status.modelList = []; status.models = null; } setAiCfg(a); status.ai = null; render(true); }
  if (el.dataset.p) { setPrefs({ [el.dataset.p]: el.value }); if (el.dataset.p === 'tz') { A.recomputeFloatingReminders(); toast(`Planning time zone: ${el.value}`); } render(true); if (el.dataset.p === 'palette') $(`[data-p="palette"][value="${el.value}"]`)?.focus({ preventScroll: true }); }
  const act = el.dataset.a;
  if (act === 'autotz') { setPrefs({ autoTz: el.checked }); if (el.checked && prefs().tz !== deviceTz()) { setPrefs({ tz: deviceTz(), lastTzSeen: deviceTz() }); A.recomputeFloatingReminders(); } render(true); }
  if (act === 'groupToday' || act === 'autoplan') setPrefs({ [act === 'autoplan' ? 'autoPlan' : act]: el.checked });
  if (act === 'notify') { if (el.checked && 'Notification' in window && Notification.permission !== 'granted') { const r = await Notification.requestPermission(); if (r !== 'granted') { el.checked = false; toast('Notifications were not allowed by the browser'); } } setPrefs({ notify: el.checked }); render(true); }
  if (act === 'emailrem') { try { const r = await callScript('settings', { emailReminders: el.checked }); setPrefs({ emailReminders: r.emailReminders }); toast(r.emailReminders ? 'Email reminders on (checked every 10 minutes)' : 'Email reminders off'); } catch (err) { el.checked = !el.checked; toast(err.message); } }
  if (act === 'import') { const f = el.files[0]; if (!f) return; try { const j = JSON.parse(await f.text()); const recs = (j.records || j).filter(r => r && r.id && r.kind); if (!recs.length) throw new Error('No records found'); const cur = new Map([...store.recs.entries()]); for (const r of recs) { const c = cur.get(r.id); cur.set(r.id, { ...r, _dirty: true, _baseRev: c?._baseRev || 0, _base: c?._base }); } await replaceAll([...cur.values()]); toast(`Imported ${recs.length} items`); sync(); } catch (err) { toast('Import failed: ' + err.message); } }
});
document.addEventListener('click', async (e) => {
  const b = e.target.closest('.set [data-a]'); if (!b || b.tagName === 'INPUT') return; e.preventDefault();
  const a = b.dataset.a;
  if (a === 'managetags') { openTagManager(); return; }
  if (a === 'openroster') { go('roster'); return; }
  if (a === 'downloadsnapshot') {
    if (manualBackupState.running) return;
    status.backup = null;
    try {
      const result = await downloadSnapshot();
      status.backup = {ok:true, msg:`Your ZIP is ready and the download has started: ${result.filename}`};
      toast('Backup ZIP download started');
    } catch (err) {
      status.backup = {ok:false, msg:err.message || 'The backup could not be completed. Please try again.'};
    }
    render(true); return;
  }
  if (a === 'saveworkspace' || a === 'workspacecheck') {
    const parseId = value => { if (!value) return ''; const match = value.match(/(?:\/folders\/|\/d\/|[?&]id=)([A-Za-z0-9_-]+)/); return match ? match[1] : value; };
    const rootFolderId = parseId(val('[data-w="rootFolderId"]'));
    const rosterFileId = parseId(val('[data-w="rosterFileId"]'));
    status.workspace = { ok:true, msg:'Connecting…' }; render(true);
    try {
      if (a === 'saveworkspace') {
        await Notes.connectWorkspace(rootFolderId, rosterFileId ? {rosterFileId} : {});
        if (rosterFileId) Notes.setWorkspaceConfig({rosterFileId});
      } else await Notes.refreshWorkspaceStatus();
      status.workspace = {ok:true, msg:'Drive folder connected. Notes and files sync in the background.'}; render(true);
      await Promise.all([Notes.syncDriveNotes({force:true}), refreshNotionRoster({force:true})]);
      status.workspace = { ok: !Notes.noteState.error, msg: Notes.noteState.error || (Notes.noteState.pending ? 'Drive connection ready. Remaining notes and files will continue syncing.' : 'Drive connection ready. Notes and files are up to date.') };
    } catch (err) { status.workspace = {ok:false, msg:err.message}; }
    render(true); return;
  }
  if (a === 'savesync') {
    const url = val('[data-s="url"]'), secret = val('[data-s="secret"]');
    if (!/^https:\/\/script\.google(usercontent)?\.com\/.+\/exec$/.test(url)) { status.sync = { ok: false, msg: 'The URL should look like https://script.google.com/macros/s/…/exec' }; return render(true); }
    setSyncCfg({ url, secret }); status.sync = { ok: true, msg: 'Testing…' }; render(true);
    try { const r = await callScript('ping'); status.keys = r.keys;
      // Joining an existing account: drop this device's untouched example data so it isn't duplicated.
      if (r.rev > 0 && !((await getMeta('lastRev')) || 0)) { const drop = [...store.recs.values()].filter(x => x.seed && x.updatedAt === x.createdAt && !x._baseRev); drop.forEach(x => store.recs.delete(x.id)); const { putMany } = await import('./db.js'); await putMany(drop.map(x => ({ ...x, deleted: true, _dirty: false }))); } setPrefs({ emailReminders: r.emailReminders }); status.sync = { ok: true, msg: `Connected to ${r.email || 'your Google account'} · backend v${r.version}` }; await sync(); }
    catch (err) { status.sync = { ok: false, msg: err.message }; }
    render(true);
  }
  if (a === 'syncnow') { await sync(); render(true); }
  if (a === 'savekey' || a === 'delkey') {
    const c = aiCfg(); const key = a === 'delkey' ? '' : val('[data-ai="key"]'); if (a === 'savekey' && !key) return;
    if (c.route === 'script' && c.provider !== 'compatible') { try { const r = await callScript('setKey', { provider: c.provider, key }); status.keys = r.keys; status.ai = { ok: true, msg: key ? 'Key saved in your Google script' : 'Key removed' }; } catch (err) { status.ai = { ok: false, msg: err.message + (syncCfg().url ? '' : ' — connect the Google script first, or choose “Directly from this device”.') }; } }
    else { c.keys = { ...(c.keys || {}), [c.provider]: key || undefined }; setAiCfg(c); status.ai = { ok: true, msg: key ? 'Key saved on this device only' : 'Key removed from this device' }; }
    render(true);
  }
  if (a === 'models') { status.models = { ok: true, msg: 'Loading…' }; render(true); try { const m = await listModels(); status.modelList = m; status.models = { ok: true, msg: `${m.length} models available — pick one in the Model box (cheaper “flash”, “mini”, “haiku” or “:free” models are plenty for this app).` }; } catch (err) { status.models = { ok: false, msg: err.message }; } render(true); }
  if (a === 'testai') { status.ai = { ok: true, msg: 'Testing…' }; render(true); try { const t0 = Date.now(); const r = await complete({ system: 'Reply with JSON only.', user: 'Return {"ok": true, "word": "<one friendly word>"}' }); status.ai = { ok: !!r.json?.ok || aiCfg().provider === 'demo', msg: r.json ? `Working · replied in ${((Date.now() - t0) / 1000).toFixed(1)} s` : `Replied, but not in JSON: ${String(r.text).slice(0, 80)}` }; } catch (err) { status.ai = { ok: false, msg: err.message }; } render(true); }
  if (a === 'saveroster') { setRosterCfg({ sheetUrl: val('[data-r="sheetUrl"]'), tab: val('[data-r="tab"]'), name: val('[data-r="name"]'), codes: val('[data-r="codes"]'), layout: val('[data-r="layout"]') || 'auto' }); await refreshRoster(true); }
  if (a === 'export') download(`tasks-${todayStr(prefs().tz)}.json`, JSON.stringify({ exportedAt: new Date().toISOString(), records: [...store.recs.values()].filter(r => !r.deleted).map(r => { const o = { ...r }; delete o._base; delete o._dirty; delete o._baseRev; return o; }) }, null, 1), 'application/json');
  if (a === 'exportmd') download(`tasks-${todayStr(prefs().tz)}.md`, toMarkdown(), 'text/markdown');
  if (a === 'updateapp') {
    b.disabled = true;
    try {
      const { commitEdits } = await import('./editor.js');
      commitEdits();
      const { flush } = await import('./store.js');
      await flush();
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg) await reg.update();
      location.reload();
    } catch (err) { b.disabled = false; toast(err.message); }
  }
  if (a === 'signout') { const { confirm } = await import('./dialogs.js'); confirm('Remove all data from this device?', 'Tasks, settings, AI keys stored on this device and the sync secret are removed from this browser. Unsynced changes will be lost. Your Google Sheet is not affected.', 'Remove', async () => { await wipe(); localStorage.clear(); if ('caches' in window) for (const k of await caches.keys()) await caches.delete(k); location.replace(location.pathname); }); }
  if (a === 'help') { const { help } = await import('./dialogs.js'); help(); }
});
function download(name, text, type) { const u = URL.createObjectURL(new Blob([text], { type })); const l = document.createElement('a'); l.href = u; l.download = name; document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(u), 1000); }
function toMarkdown() {
  const out = []; const name = (t) => { const c = t.container || {}; return c.id ? (store.recs.get(c.id)?.title || '') : 'Unassigned'; };
  for (const t of all('task').filter(t => !t.trashedAt)) {
    out.push(`## ${t.status === 'open' ? '[ ]' : '[x]'} ${t.title}\n\n- List: ${name(t)}\n- Start: ${t.start?.date || t.start?.kind || ''}\n- Deadline: ${t.deadline || ''}\n- Tags: ${(t.tags || []).join(', ')}\n\n${t.note || ''}\n\n${(t.checklist || []).map(c => `- [${checklistDone(c) ? 'x' : ' '}] ${c.text}`).join('\n')}\n${(t.sources || []).map(s => `- Source: ${s.title} ${s.url || ''}`).join('\n')}\n`);
  }
  return `# Tasks export ${new Date().toISOString()}\n\n` + out.join('\n---\n\n');
}
let rosterBusy = false;
export async function refreshRoster(force) {
  const r = rosterCfg(); if (!r.sheetUrl && !r.csvUrl) return;
  const c = rosterCache(); if (!force && c?.fetchedAt && Date.now() - c.fetchedAt < 6 * 3600e3 && c.cfgKey === JSON.stringify(r)) return;
  if (rosterBusy || !syncCfg().url) { if (force && !syncCfg().url) { status.roster = { ok: false, msg: 'Connect your Google script first (section 1).' }; render(true); } return; }
  rosterBusy = true; if (force) { status.roster = { ok: true, msg: 'Loading roster…' }; render(true); }
  try {
    const res = await callScript('roster', { sheetUrl: r.sheetUrl, tab: r.tab });
    const today = todayStr(prefs().tz); let events = [], layout = '';
    for (const tab of res.tabs) { const p = parseRoster(tab.values, r, today); events.push(...p.events); layout = layout || p.layout; }
    const seen = new Set(); events = events.filter(e => { const k = e.date + e.start + e.title; if (seen.has(k)) return false; seen.add(k); return true; }).sort((a, b) => (a.date + (a.start || '')).localeCompare(b.date + (b.start || '')));
    setRosterCache({ fetchedAt: Date.now(), events, layout, cfgKey: JSON.stringify(r), title: res.title });
    status.roster = { ok: events.length > 0, msg: events.length ? `Read ${events.length} shifts from “${res.title}” (${res.tabs.map(t => t.name).join(', ')}).` : `Connected to “${res.title}” but found no shifts. Tabs: ${res.allTabs.join(', ')}. Check the tab name, your name, and the layout.` };
  } catch (err) { const prev = rosterCache(); setRosterCache({ ...(prev || {}), error: `Roster: ${err.message}` }); status.roster = { ok: false, msg: err.message }; }
  finally { rosterBusy = false; render(true); }
}
