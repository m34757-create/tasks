import test from 'node:test';
import assert from 'node:assert/strict';
import { splitTaskTitle } from '../js/task-title.js';

test('the supplied morning range is separated from its task description', () => {
  assert.deepEqual(splitTaskTitle('8:30–9:30 am · FRCR: 20 timed questions and a quick review'), {
    time: '8:30–9:30 am', title: 'FRCR: 20 timed questions and a quick review',
    fixed: false, originalTime: '8:30–9:30 am',
  });
});

test('the supplied Fixed prefix selects the fixed presentation without losing the time', () => {
  assert.deepEqual(splitTaskTitle('Fixed: 10–10:15 am · Follow up with Nat'), {
    time: '10:00–10:15 am', title: 'Follow up with Nat', fixed: true,
    originalTime: '10–10:15 am',
  });
});

test('evening ranges use a 12-hour am/pm display', () => {
  assert.equal(splitTaskTitle('7:30–7:55 pm · FRCR recall: 25 minutes, then stop.').time, '7:30–7:55 pm');
});

test('single times match the reference and preserve task wording', () => {
  assert.deepEqual(splitTaskTitle('07:00 Hit the gym with Alex'), {
    time: '7:00 am', title: 'Hit the gym with Alex', fixed: false, originalTime: '07:00',
  });
  assert.equal(splitTaskTitle('8am — Coffee with Sarah').time, '8:00 am');
  assert.equal(splitTaskTitle('15:30 Budget review').time, '3:30 pm');
});

test('dotted meridiems, case and supported range dashes are recognized', () => {
  for (const dash of ['-', '–', '—', 'to']) {
    assert.equal(splitTaskTitle(`  FIXED: 7:30 ${dash} 7:55 P.M. • Review cases`).time, '7:30–7:55 pm');
    assert.equal(splitTaskTitle(`  FIXED: 7:30 ${dash} 7:55 P.M. • Review cases`).fixed, true);
  }
});

test('noon, midnight and a shared meridiem crossing noon are correct', () => {
  assert.equal(splitTaskTitle('12 am · Check in').time, '12:00 am');
  assert.equal(splitTaskTitle('12 pm · Lunch').time, '12:00 pm');
  assert.equal(splitTaskTitle('11–1 pm · Workshop').time, '11:00 am–1:00 pm');
  assert.equal(splitTaskTitle('11 am–1 · Workshop').time, '11:00 am–1:00 pm');
});

test('explicit and shared-meridiem overnight ranges remain overnight', () => {
  assert.equal(splitTaskTitle('11 pm–1 am · Night shift').time, '11:00 pm–1:00 am');
  assert.equal(splitTaskTitle('11 pm–1 · Night shift').time, '11:00 pm–1:00 am');
  assert.equal(splitTaskTitle('11–1 am · Night shift').time, '11:00 pm–1:00 am');
  assert.equal(splitTaskTitle('11:00 pm–1:30 am · Night shift').time, '11:00 pm–1:30 am');
});

test('explicit 24-hour tokens can accompany a meridiem on the other endpoint', () => {
  assert.equal(splitTaskTitle('13:00–2 pm · Review').time, '1:00–2:00 pm');
  assert.equal(splitTaskTitle('11 pm–00:30 · Review').time, '11:00 pm–12:30 am');
});

test('ordinary numeric titles, durations and dates are unchanged', () => {
  for (const title of ['20 timed questions', '10–15 minutes of meditation', '25 min walk', '2026-12-03 plan', '4/12/2026 appointment', '1. Read chapter', '12 steps', 'Fixed: 10 questions']) {
    assert.equal(splitTaskTitle(title), null, title);
  }
});

test('invalid clocks cannot be parsed through a valid shorter prefix', () => {
  for (const title of ['25:00 Review', '12:60 Review', '9:5 Review', '10:300 Review', '100:30 Review', '08:30.5 Review', '0 am Review', '13 pm Review', '8:30–25:00 Review', '8:30–9:75 Review']) {
    assert.equal(splitTaskTitle(title), null, title);
  }
});

test('a clear boundary and task description are required', () => {
  for (const title of ['08:30', '8:30–9:30 am', '08:30 ·', '08:30meeting', '08:30amazing', '08:30 / 09:30', '08:30 ---']) {
    assert.equal(splitTaskTitle(title), null, title);
  }
});

test('common title separators are removed only at the time boundary', () => {
  for (const separator of [' · ', ' • ', ' | ', ' / ', ': ', '. ', ' — ', ' - ']) {
    assert.equal(splitTaskTitle(`08:30${separator}Read A/B: chest – abdomen`).title, 'Read A/B: chest – abdomen');
  }
});

test('the stored input is unchanged and output remains plain text', () => {
  const original = 'Fixed: 10–10:15 am · <Review> & discuss "cases"';
  assert.equal(splitTaskTitle(original).title, '<Review> & discuss "cases"');
  assert.equal(original, 'Fixed: 10–10:15 am · <Review> & discuss "cases"');
});

test('nonstring values are not coerced into titles', () => {
  for (const value of [null, undefined, 830, {}, []]) assert.equal(splitTaskTitle(value), null);
});

test('an Optional time prefix is formatted while optional meaning remains visible', () => {
  const original = 'Optional: 4:30–4:50 pm · Check next week’s roster and choose two FRCR study priorities.';
  assert.deepEqual(splitTaskTitle(original), {
    time: '4:30–4:50 pm',
    title: 'Optional: Check next week’s roster and choose two FRCR study priorities.',
    fixed: false,
    originalTime: '4:30–4:50 pm',
  });
  assert.equal(splitTaskTitle('OPTIONAL: 8 am · Read a chapter').title, 'Optional: Read a chapter');
  assert.equal(original, 'Optional: 4:30–4:50 pm · Check next week’s roster and choose two FRCR study priorities.');
});

test('untimed or malformed Optional titles keep their original presentation', () => {
  for (const title of ['Optional: Read a chapter', 'Optional: 20 questions', 'Optional: 4:99 pm · Review', 'Optional: 25:00 · Review', 'Optional: 4:30 pm', 'Optional: 4:30 pm ·']) {
    assert.equal(splitTaskTitle(title), null, title);
  }
});
