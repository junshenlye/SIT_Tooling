// Free time in one or a few buildings over many days, as text: one server overview read per day.
import { RbsError } from '../shared/config.js';
import { clock, currentHalfHour, minutes, today } from '../shared/time.js';
import { WEEKDAYS } from './plan.js';

export const MAX_DAYS = 31;
const DAY = 24 * 60 * 60_000;
// Errors that every later day would meet too.
const FATAL = new Set(['LOGIN_REQUIRED', 'LOGIN_BLOCKED', 'MFA_REQUIRED', 'PORTAL_CHANGED']);

export function days({ date, until, weekdays }) {
  const [first, last] = [date, until].map(value => Date.parse(`${value}T00:00:00Z`));
  if ([date, until].some((value, i) => new Date([first, last][i] || 0).toISOString().slice(0, 10) !== value)) {
    throw new RbsError('INVALID_DATE', 'Use real dates in YYYY-MM-DD format.');
  }
  if (date < today()) throw new RbsError('INVALID_DATE', 'That date has already passed in Singapore.');
  if (last < first || (last - first) / DAY >= MAX_DAYS) {
    throw new RbsError('INVALID_DATE', `Give an until date on or after date, at most ${MAX_DAYS} days in all.`);
  }
  const all = [];
  for (let at = first; at <= last; at += DAY) {
    // WEEKDAYS starts on Monday; getUTCDay on Sunday.
    const weekday = WEEKDAYS[(new Date(at).getUTCDay() + 6) % 7];
    if (!weekdays?.length || weekdays.includes(weekday)) all.push({ date: new Date(at).toISOString().slice(0, 10), weekday });
  }
  return all;
}

// "09:00-11:00, 14:00-15:00": the runs of free half hours that last long enough.
export function freeRanges(starts, cells, atLeast) {
  const ranges = [];
  let open;
  starts.forEach((start, index) => {
    if (cells[index] !== 'free') return;
    open ??= start;
    if (cells[index + 1] === 'free') return;
    const end = minutes(start) + 30;
    if (end - minutes(open) >= atLeast) ranges.push(`${open}-${clock(end)}`);
    open = undefined;
  });
  return ranges.join(', ');
}

export async function snapshot(rbs, { from = '07:00', to = '22:00', buildings, kind, duration = 60, ...range },
  { progress, stop } = {}) {
  const wanted = days(range);
  const results = [];
  for (const [index, { date, weekday }] of wanted.entries()) {
    if (stop?.aborted) break;
    progress?.(index, wanted.length);
    // Today starts at the half hour now in progress.
    const start = date === today() ? [currentHalfHour(), from].sort()[1] : from;
    if (start >= to) continue;
    try {
      const day = await rbs('overview', { date, from: start, to, buildings, ...(kind && { kind }) });
      const free = {};
      for (const room of day.rooms) {
        const ranges = freeRanges(day.starts, room.cells, duration);
        if (ranges) free[room.room] = ranges;
      }
      results.push({ date, weekday, status: day.status, free });
    } catch (error) {
      // Before anything was read, the failure is the answer.
      if (!results.length && FATAL.has(error.code)) throw error;
      results.push({ date, weekday, status: 'not_read', reason: error.code ?? 'FAILED' });
      if (FATAL.has(error.code)) break;
    }
  }
  const incomplete = results.length < wanted.length || results.some(day => day.status !== 'complete');
  return { status: incomplete ? 'partial' : 'complete', from, to, buildings, free_at_least_minutes: duration,
    days: results, not_reached: wanted.slice(results.length).map(day => day.date) };
}
