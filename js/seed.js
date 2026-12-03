// First-run example data (fictional). Delete any of it freely.
import * as A from './actions.js';
import { store } from './store.js';
import { todayStr, addDays } from './tz.js';
import { prefs } from './state.js';
export function seed() {
  const d = todayStr(prefs().tz);
  const training = A.newArea({ title: 'Training', seed: true });
  const home = A.newArea({ title: 'Home', seed: true });
  const port = A.newProject({ seed: true, title: 'NZ portfolio', areaId: training.id, deadline: addDays(d, 11), note: 'Gather evidence for the supervision review.', headings: [{ id: 'hEvid', title: 'Evidence' }, { id: 'hMeet', title: 'Meeting preparation' }] });
  const frcr = A.newProject({ seed: true, title: 'FRCR 2A revision', areaId: training.id, note: 'Exam date is the project deadline. Study sessions are separate tasks and can move with the roster.' });
  A.newTask({ seed: true, title: 'Prepare supervision review', container: { type: 'project', id: port.id }, headingId: 'hMeet', start: { kind: 'date', date: d }, deadline: addDays(d, 11),
    note: 'Bring feedback forms and a short case reflection.\n\nInstructions for AI: only suggest steps a source supports. Don’t propose dates — I schedule around the roster.',
    checklist: [{ id: 'c1', text: 'Find previous review', done: true }, { id: 'c2', text: 'Collect feedback forms', done: false }, { id: 'c3', text: 'Choose a case', done: false }],
    sources: [{ id: 'sPrev', kind: 'text', title: 'Previous review (example)', text: 'Supervision review — example text.\nGoals: (1) independent reporting of CT chest for PE; (2) lead one teaching session.\nActions before next review: MSF summary to be signed by supervisor before next review. Next time include a written reflection on one complex case.', addedAt: Date.now() }] }, 'seed');
  A.newTask({ seed: true, title: 'Collect feedback forms', container: { type: 'project', id: port.id }, headingId: 'hEvid', start: { kind: 'date', date: addDays(d, 1) } }, 'seed');
  A.newTask({ seed: true, title: 'Chest CT – 25 cases', container: { type: 'project', id: frcr.id }, start: { kind: 'date', date: d }, repeat: { mode: 'after', freq: 'day', interval: 3, series: 'sChest' } }, 'seed');
  A.newTask({ seed: true, title: 'Read PET-CT review article', container: { type: 'project', id: frcr.id }, start: { kind: 'date', date: d }, evening: true }, 'seed');
  A.newTask({ seed: true, title: 'Plan Colombo move budget', container: { type: 'area', id: home.id }, start: { kind: 'anytime' } }, 'seed');
  A.newTask({ seed: true, title: 'Renew passport?', note: 'Captured on phone' }, 'seed');
  A.newTask({ seed: true, title: 'Welcome! Open Settings to connect sync and AI', note: 'This is example data — delete anything you like.\n\nPress ? on the Mac for keyboard shortcuts. On the phone, tap a task to open it and long-press to select several.', start: { kind: 'date', date: d } }, 'seed');
  store.undo.length = 0;
}
