// Many bookings at once, for an agent. Prepare only asks RBS questions; the booking and cancelling calls
// take the exact lines the user was shown, so the agent app's permission prompt says what will happen.
import { randomUUID } from 'node:crypto';
import { wasNotSent } from '../client/index.js';
import { overlaps } from '../shared/rows.js';
import { RbsError } from '../shared/config.js';
import { clock, minutes } from '../shared/time.js';
import { kindOf, withKind } from '../shared/kinds.js';

export const MAX_ITEMS = 20;
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const PLAN_MS = 15 * 60_000;
const ROOMS_TRIED = 5; // When the rooms are picked here.
// After these, trying the next one would be pointless or unsafe.
const STOP = new Set(['BOOKING_NOT_ALLOWED', 'LOGIN_BLOCKED', 'NOT_CONFIGURED', 'BUSY']);
// While preparing: one read failed, so the next may work; or RBS is down, so none will.
const ONE_READ = new Set(['TIMEOUT', 'UNVERIFIED', 'UNEXPECTED_RESPONSE']);
const NO_MORE_READS = new Set([...STOP, 'PORTAL_UNAVAILABLE']);
// These say something about one room, or one wanted time, only.
const ROOM_ONLY = error => /^(?:INVALID|ROOM_)/.test(error.code ?? '');

const utc = date => new Date(`${date}T00:00:00Z`);
const weekday = date => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][utc(date).getUTCDay()];
// The Monday of the date's week. RBS's allowance is "this week"; RBS itself has the last word.
const weekOf = date => new Date(utc(date) - ((utc(date).getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
const isDate = date => /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(+utc(date)) &&
  utc(date).toISOString().slice(0, 10) === date;
const sameTime = (a, b) => a.date === b.date && a.from < b.to && b.from < a.to;

export const line = item => `${weekday(item.date)} ${item.date} ${item.from}-${item.to} ${item.room} ` +
  `(${withKind(item.kind).kind ? `${kindOf(item.kind).label}, ` : ''}${item.attendees} people, ${item.purpose})`;

// Every date from `date` to `until`, both included, on the weekdays (that of `date` unless given).
export function repeatDates(date, { until, weekdays, except = [] }) {
  if (![date, until, ...except].every(isDate)) {
    throw new RbsError('INVALID_PLAN', 'Use real dates in YYYY-MM-DD format.');
  }
  if (utc(until) - utc(date) > 366 * 86_400_000) {
    throw new RbsError('INVALID_PLAN', 'Repeat for a year at most.');
  }
  const days = weekdays?.length ? weekdays : [weekday(date)];
  const dates = [];
  for (let at = +utc(date); at <= +utc(until); at += 86_400_000) {
    const day = new Date(at).toISOString().slice(0, 10);
    if (days.includes(weekday(day)) && !except.includes(day)) dates.push(day);
  }
  return dates;
}

// One entry per booking wanted, in the order given.
function expand(items) {
  const each = items.map(({ repeat, ...item }) =>
    (repeat ? repeatDates(item.date, repeat) : [item.date]).map(date => ({ ...item, date })));
  const count = each.flat().length;
  const empty = each.findIndex(dates => !dates.length);
  if (empty >= 0) throw new RbsError('INVALID_PLAN', `The repeat of item ${empty + 1} gives 0 dates.`);
  if (!count || count > MAX_ITEMS) {
    throw new RbsError('INVALID_PLAN', `That is ${count} bookings. Give 1 to ${MAX_ITEMS}.`);
  }
  return each.flat();
}

function halfHours(from, to) {
  const valid = [from, to].every(time => /^(?:[01]\d|2[0-3]):(?:00|30)$/.test(time)) && from < to;
  if (!valid) return undefined;
  return Array.from({ length: (minutes(to) - minutes(from)) / 30 }, (_, i) => clock(minutes(from) + i * 30));
}

// A clash between two wanted times, which RBS cannot see while neither is booked yet.
function clash(item, room, accepted) {
  for (const other of accepted) {
    if (other.date !== item.date) continue;
    if (sameTime(item, other)) return 'overlaps_in_plan';
    if (kindOf(item.kind).gapRule && room.toUpperCase() === other.room.toUpperCase() &&
      (minutes(item.from) - minutes(other.to) === 30 || minutes(other.from) - minutes(item.to) === 30)) {
      return 'lone_gap';
    }
  }
}

export function createPlanner({ rbs, now = Date.now }) {
  const plans = new Map(); // plan id -> { items, at }. Used once.
  // Changes with no clear outcome. A person must check them, so they are not sent again while this runs.
  const unclearBookings = [];
  const unclearCancels = new Set();
  const unclear = item => unclearBookings.some(other => sameTime(item, other));
  // What this process booked, so that a plan prepared earlier cannot take the same time in another room.
  const made = [];

  async function heldBookings() {
    // Bookings awaiting approval are in their own list, and still take up the time.
    const held = [];
    for (const filter of ['upcoming', 'pending']) held.push(...(await rbs('bookings', { filter })).bookings);
    return held;
  }

  // The given rooms, or the first free ones a search returns.
  async function roomsFor({ date, from, to, rooms, near, buildings, kind, attendees }) {
    if (rooms?.length) return { rooms };
    const found = await rbs('find', { date, from, to, ...(near && { near }), ...(buildings && { buildings }),
      ...withKind(kind) });
    return {
      rooms: found.rooms.filter(room => !(room.capacity && attendees > room.capacity))
        .slice(0, ROOMS_TRIED).map(room => room.room),
      ...(found.status !== 'complete' && { search: found.status }),
    };
  }

  async function prepare({ items }, { progress = () => {} } = {}) {
    const wanted = expand(items);
    const held = await heldBookings();
    const accepted = [];
    const weeks = new Map();
    const results = [];
    let halted;

    // Each kind is counted on its own; RBS reports the allowance that applies.
    function week({ date, kind }, allowance) {
      const start = weekOf(date);
      const key = start + (withKind(kind).kind ?? '');
      const used = weeks.get(key) ?? { week_of: start, ...withKind(kind), allowance_minutes: allowance, planned_minutes: 0 };
      weeks.set(key, used);
      return used;
    }

    async function choose(item, slots, rooms, tried) {
      const { date, from, to } = item;
      for (const room of rooms) {
        const early = clash(item, room, accepted);
        if (early) { tried.push({ room, reason: early }); continue; }
        let answer;
        try {
          answer = await rbs('check', { room, date, slots, ...withKind(item.kind) });
        } catch (error) {
          if (!ROOM_ONLY(error)) throw error;
          tried.push({ room, reason: error.code, message: error.message });
          continue;
        }
        const tooSmall = answer.capacity && item.attendees > Number(answer.capacity);
        if (answer.verdict !== 'ok' || tooSmall) {
          if (answer.reason === 'credits') week(item, answer.credits_minutes);
          tried.push({ room, reason: answer.verdict !== 'ok' ? answer.reason ?? 'unknown' : 'capacity' });
          continue;
        }
        const used = week(item, answer.credits_minutes);
        const length = slots.length * 30;
        if (used.planned_minutes + length > (used.allowance_minutes ?? Infinity)) {
          tried.push({ room, reason: 'over_weekly_allowance' });
          return;
        }
        used.planned_minutes += length;
        return { date, from, to, room: answer.room ?? room.toUpperCase(), slots, attendees: item.attendees,
          purpose: item.purpose ?? kindOf(item.kind).purposes[0], ...withKind(item.kind) };
      }
    }

    for (const [index, item] of wanted.entries()) {
      progress(index, wanted.length);
      const { date, from, to } = item;
      const slots = halfHours(from, to);
      const skip = (status, extra) => results.push({ date, weekday: weekday(date), from, to, status, ...extra });
      if (halted) { skip('not_checked', { reason: halted }); continue; }
      if (!slots) { skip('invalid_time'); continue; }
      if (held.some(row => overlaps(row, item))) { skip('already_have_a_booking_then'); continue; }
      if (unclear(item)) { skip('unconfirmed_earlier'); continue; }
      const tried = [];
      try {
        const { rooms, search } = await roomsFor(item);
        const found = search && { search };
        if (!rooms.length) { skip('cannot', { reason: 'no_room_free', ...found }); continue; }
        const chosen = await choose(item, slots, rooms, tried);
        if (chosen) {
          accepted.push(chosen);
          skip('ok', { room: chosen.room, ...(tried.length && { tried }) });
        } else {
          skip('cannot', { tried, ...found });
        }
      } catch (error) {
        const failure = { reason: error.code, message: error.message };
        if (ONE_READ.has(error.code) || NO_MORE_READS.has(error.code)) {
          if (NO_MORE_READS.has(error.code)) halted = error.code;
          skip('not_checked', { ...failure, ...(tried.length && { tried }) });
        } else if (ROOM_ONLY(error)) {
          skip('cannot', failure);
        } else {
          throw error;
        }
      }
    }
    const summary = { items: results, booked: false, weeks: [...weeks.values()].map(used => ({ ...used,
      ...(used.allowance_minutes !== undefined &&
        { left_minutes: Math.max(0, used.allowance_minutes - used.planned_minutes) }) })) };
    if (!accepted.length) return { ...summary, note: 'Nothing here can be booked.' };
    const id = randomUUID().slice(0, 8);
    plans.set(id, { items: accepted, at: now() });
    return { plan_id: id, expires_in_minutes: PLAN_MS / 60_000, will_book: accepted.map(line), ...summary,
      note: 'Nothing is booked yet. Call rbs_book_plan now only if the user\'s own message asked for these ' +
        'bookings; otherwise show will_book and what was left out, and ask once.' };
  }

  // `stop` ends it between two items; the one being sent always finishes.
  async function book({ plan_id: id, bookings }, { progress, stop } = {}) {
    const plan = plans.get(id);
    if (!plan || now() - plan.at >= PLAN_MS) {
      plans.delete(id);
      throw new RbsError('PLAN_EXPIRED', 'That plan was already used or has expired. Prepare it again.');
    }
    const lines = plan.items.map(line);
    if (bookings.length !== lines.length || bookings.some((text, i) => text !== lines[i])) {
      throw new RbsError('PLAN_MISMATCH', 'Pass the will_book lines of that plan exactly, all of them, in order.');
    }
    plans.delete(id); // One attempt per plan, whatever happens.
    return each(plan.items, line, async item => {
      // An older plan may hold a time that has since had an unclear outcome.
      if (unclear(item)) return { status: 'not_sent', reason: 'unconfirmed_earlier' };
      if (made.some(other => other.at >= plan.at && sameTime(item, other))) {
        return { status: 'not_sent', reason: 'already_have_a_booking_then' };
      }
      const { date, room, slots, attendees, purpose, kind } = item;
      const answer = await rbs('book', { room, date, slots, attendees, purpose, ...withKind(kind) });
      if (answer.status === 'booked') made.push({ ...item, at: now() });
      return { status: answer.status, reason: answer.reason };
    }, { progress, stop, onUnclear: item => unclearBookings.push(item) });
  }

  async function cancel({ bookings, reason }, { progress, stop } = {}) {
    const held = await heldBookings();
    const sent = new Set();
    const name = wanted => `${wanted.date} ${wanted.time} ${wanted.room} [${wanted.booking_id}]`;
    return each(bookings, name, async wanted => {
      const id = wanted.booking_id;
      if (unclearCancels.has(id)) return { status: 'refused', reason: 'unconfirmed_earlier' };
      if (sent.has(id)) return { status: 'refused', reason: 'listed_twice' };
      // What the user was shown must be what that booking number really is.
      const real = held.find(row => row.bookingId === id);
      if (!real) return { status: 'refused', reason: 'not_found' };
      if (['room', 'date', 'time'].some(key => real[key] !== wanted[key])) {
        return { status: 'refused', reason: 'details_do_not_match' };
      }
      sent.add(id);
      const answer = await rbs('cancel', { bookingId: id, reason });
      return { status: answer.status, reason: answer.reason, state: answer.state };
    }, { progress, stop, onUnclear: wanted => unclearCancels.add(wanted.booking_id) });
  }

  // One at a time. Stops at the first unclear outcome: it must be checked by a person first.
  async function each(items, name, act, { progress = () => {}, stop, onUnclear }) {
    const results = [];
    let stopped;
    for (const [index, item] of items.entries()) {
      if (stopped || stop?.aborted) {
        results.push({ item: name(item), status: 'not_attempted' });
        continue;
      }
      progress(index, items.length);
      let outcome;
      try {
        outcome = await act(item);
      } catch (error) {
        outcome = { status: wasNotSent(error) ? 'not_sent' : 'unconfirmed', reason: error.code ?? 'FAILED' };
        stopped = STOP.has(error.code);
      }
      results.push({ item: name(item), ...outcome });
      if (outcome.status === 'unconfirmed') {
        onUnclear(item);
        stopped = true;
      }
    }
    return { results, ...(results.some(result => result.status === 'unconfirmed') && {
      note: 'One outcome is unclear. Do not retry it. Ask the user to check their bookings in RBS.' }) };
  }

  return { prepare, book, cancel };
}
