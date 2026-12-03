// Repeat rules. One live copy exists at a time; completing it creates the next copy.
// fixed: next date follows the calendar rule from the occurrence date (not the completion date).
// after: next date = completion date + interval.
import { addDays, addMonths, dow, daysBetween, DOW, parseYmd } from './tz.js';
export function step(date, rule) {
  const n = Math.max(1, rule.interval || 1);
  if (rule.freq === 'day') return addDays(date, n);
  if (rule.freq === 'week') return addDays(date, 7 * n);
  if (rule.freq === 'month') return addMonths(date, n);
  if (rule.freq === 'year') return addMonths(date, 12 * n);
  return addDays(date, 1);
}
function matchesWeekly(date, rule) {
  // Weekly rule with specific weekdays and interval counted in weeks from the anchor.
  if (!rule.byDay || !rule.byDay.includes(dow(date))) return false;
  const n = Math.max(1, rule.interval || 1); if (n === 1) return true;
  const weekStart = (d) => addDays(d, -((dow(d) + 6) % 7));
  return Math.floor(daysBetween(weekStart(rule.anchor), weekStart(date)) / 7) % n === 0;
}
export function nextFixed(rule, after) {
  if (rule.freq === 'week' && rule.byDay && rule.byDay.length) {
    let d = addDays(after, 1);
    for (let i = 0; i < 7 * 60; i++, d = addDays(d, 1)) if (matchesWeekly(d, rule)) return d;
    return null;
  }
  let d = rule.anchor; if (!d) return step(after, rule);
  let guard = 0; while (d <= after && guard++ < 5000) d = step(d, rule);
  return d;
}
// Returns the start date of the next copy, never in the past.
export function nextStart(rule, { occurrence, completedOn, today }) {
  if (rule.mode === 'after') return step(completedOn || today, rule);
  let d = nextFixed(rule, occurrence || today);
  let guard = 0; while (d && d < today && guard++ < 1000) d = nextFixed(rule, d);
  return d;
}
export function previewFixed(rule, from, count = 4) { const out = []; let d = from; for (let i = 0; i < count && d; i++) { out.push(d); d = nextFixed(rule, d); } return out; }
export function describe(rule) {
  if (!rule) return '';
  const n = rule.interval || 1, unit = { day: 'day', week: 'week', month: 'month', year: 'year' }[rule.freq];
  const every = n === 1 ? `every ${unit}` : `every ${n} ${unit}s`;
  if (rule.mode === 'after') return `${n} ${unit}${n > 1 ? 's' : ''} after completion`;
  if (rule.freq === 'week' && rule.byDay?.length) return `${n === 1 ? 'Every' : `Every ${n} weeks on`} ${rule.byDay.slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(i => DOW[i]).join(', ')}`;
  if (rule.freq === 'month') return `${every[0].toUpperCase() + every.slice(1)} on day ${parseYmd(rule.anchor).d}`;
  return every[0].toUpperCase() + every.slice(1);
}
