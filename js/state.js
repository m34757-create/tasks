// UI state and preferences shared by all screens.
import { deviceTz } from './tz.js';
export const ui = {
  route: { view: 'today', id: null }, sel: [], anchor: null, openId: null, sheetId: null,
  ai: {},            // taskId -> { status, question, result, error, chips:Set }
  plan: null, triage: null, findOpen: false, gPending: false, renderHold: false, phone: false,
};
const DEF = { tz: deviceTz(), autoTz: true, theme: 'auto', groupToday: false, autoPlan: false, notify: false, lastTzSeen: deviceTz() };
export function prefs() { try { return { ...DEF, ...JSON.parse(localStorage.getItem('prefs') || '{}') }; } catch { return { ...DEF }; } }
export function setPrefs(p) { localStorage.setItem('prefs', JSON.stringify({ ...prefs(), ...p })); }
export function rosterCfg() { try { return { sheetUrl: '', tab: '', name: '', codes: '', layout: 'auto', csvUrl: '', ...JSON.parse(localStorage.getItem('roster') || '{}') }; } catch { return {}; } }
export function setRosterCfg(c) { localStorage.setItem('roster', JSON.stringify(c)); }
export function rosterCache() { try { return JSON.parse(localStorage.getItem('rosterCache') || 'null'); } catch { return null; } }
export function setRosterCache(c) { localStorage.setItem('rosterCache', JSON.stringify(c)); }
