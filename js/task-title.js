// Presentation only: recognize a clock at the start of a task's title without
// changing its saved text, dates, reminders, or ordering.
const CLOCK = /^(\d{1,2})(?::(\d{2}))?(?:[ \t]*([ap])\.?m\.?)?/i;
const RANGE = /^[ \t]*(?:[-–—]|to\b)[ \t]*(?=\d)/i;

function readClock(text) {
  const match = text.match(CLOCK);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = match[2] === undefined ? 0 : Number(match[2]);
  const period = match[3]?.toLowerCase() || null;
  // Do not accept the valid beginning of an invalid clock, number, or decimal.
  const rest = text.slice(match[0].length);
  if (/^\d|^:\d|^\.\d/.test(rest) || minute > 59 || (period ? hour < 1 || hour > 12 : hour > 23)) return null;
  return { hour, minute, period, hasMinutes: match[2] !== undefined, length: match[0].length };
}

function minutes(clock, inferredPeriod) {
  const period = clock.period || (clock.hour >= 1 && clock.hour <= 12 ? inferredPeriod : null);
  const hour = period ? clock.hour % 12 + (period === 'p' ? 12 : 0) : clock.hour;
  return hour * 60 + clock.minute;
}

function display(value) {
  const hour = Math.floor(value / 60);
  return `${hour % 12 || 12}:${String(value % 60).padStart(2, '0')} ${hour < 12 ? 'am' : 'pm'}`;
}

export function formatClockTime(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || ''));
  return match && +match[1] < 24 && +match[2] < 60 ? display(+match[1] * 60 + +match[2]) : String(value || '');
}

export function formatClockRange(startMinutes, endMinutes = null) {
  const start = display(startMinutes);
  if (endMinutes === null) return start;
  const end = display(endMinutes);
  return start.slice(-2) === end.slice(-2) ? `${start.slice(0, -3)}–${end}` : `${start}–${end}`;
}

/**
 * splitTaskTitle('Fixed: 10–10:15 am · Follow up')
 * → { time: '10:00–10:15 am', title: 'Follow up', fixed: true,
 *     originalTime: '10–10:15 am' }
 *
 * Returns plain strings, never HTML. Callers must escape text when rendering it.
 * A null result means the complete original title should be displayed normally.
 */
export function splitTaskTitle(value) {
  if (typeof value !== 'string') return null;
  let source = value.trimStart();
  const fixedPrefix = source.match(/^fixed\s*:\s*/i);
  const fixed = !!fixedPrefix;
  if (fixed) source = source.slice(fixedPrefix[0].length);
  const optionalPrefix = !fixed && source.match(/^optional\s*:\s*/i);
  if (optionalPrefix) source = source.slice(optionalPrefix[0].length);
  const first = readClock(source);
  if (!first) return null;

  let end = first.length;
  let second = null;
  const range = source.slice(end).match(RANGE);
  if (range) {
    end += range[0].length;
    second = readClock(source.slice(end));
    if (!second) return null;
    end += second.length;
  }
  // Bare numbers/ranges such as "10–15 questions" are not clock times.
  if (!first.hasMinutes && !first.period && !second?.hasMinutes && !second?.period) return null;

  const remainder = source.slice(end);
  const separator = remainder.match(/^(?:[ \t]*[·•|/,.:–—-][ \t]*|[ \t]+)/);
  if (!separator) return null;
  const title = remainder.slice(separator[0].length).trim();
  if (!title || /^[\s·•|/,.:–—-]+$/.test(title)) return null;
  // A second clock separated by a slash is not a description of a task.
  if (/^\d{1,2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?$/i.test(title)) return null;

  let startMinutes = minutes(first, second?.period);
  let endMinutes = second ? minutes(second, first.period) : null;
  // In shared-meridiem ranges, choose the nearby half-day. "11–1 pm" means
  // 11:00–13:00; "11 pm–1" means 23:00–01:00, preserving overnight ranges.
  if (second?.period && !first.period && first.hour >= 1 && first.hour <= 12 && startMinutes > endMinutes) {
    startMinutes = (startMinutes + 720) % 1440;
  } else if (second && first.period && !second.period && second.hour >= 1 && second.hour <= 12 && endMinutes < startMinutes) {
    endMinutes = (endMinutes + 720) % 1440;
  }
  return {
    time: formatClockRange(startMinutes, endMinutes),
    // Optional is a task qualifier, so retain it in the visible description.
    title: optionalPrefix ? `Optional: ${title}` : title,
    fixed,
    originalTime: source.slice(0, end),
  };
}
