// Many bookings at once, for an agent. Prepare only asks RBS questions; the booking and cancelling calls
// take the exact lines the user was shown, so the agent app's permission prompt says what will happen.
import { randomUUID } from 'node:crypto';
import { wasNotSent } from '../client/index.js';
import { overlaps } from '../shared/rows.js';
import { RbsError } from '../shared/config.js';
import { clock, minutes } from '../shared/time.js';
import { kindOf, withKind } from '../shared/kinds.js';

export const MAX_ITEMS = 20;
const PLAN_MS = 15 * 60_000;
// After these, trying the next one would be pointless or unsafe.
const STOP = new Set(['BOOKING_NOT_ALLOWED', 'LOGIN_BLOCKED', 'NOT_CONFIGURED', 'BUSY']);
// These say something about one room only.
const ROOM_ONLY = error => /^(?:INVALID|ROOM_)/.test(error.code ?? '');

const utc = date => new Date(`${date}T00:00:00Z`);
const weekday = date => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][utc(date).getUTCDay()];
// The Monday of the date's week. RBS's allowance is "this week"; RBS itself has the last word.
const weekOf = date => new Date(utc(date) - ((utc(date).getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);

export const line = item => `${weekday(item.date)} ${item.date} ${item.from}-${item.to} ${item.room} ` +
  `(${withKind(item.kind).kind ? `${kindOf(item.kind).label}, ` : ''}${item.attendees} people, ${item.purpose})`;

function halfHours(from, to) {
  const valid = [from, to].every(time => /^(?:[01]\d|2[0-3]):(?:00|30)$/.test(time)) && from < to;
  if (!valid) return undefined;
  return Array.from({ length: (minutes(to) - minutes(from)) / 30 }, (_, i) => clock(minutes(from) + i * 30));
}

// A clash between two wanted times, which RBS cannot see while neither is booked yet.
function clash(item, room, accepted) {
  for (const other of accepted) {
    if (other.date !== item.date) continue;
    if (item.from < other.to && other.from < item.to) return 'overlaps_in_plan';
    if (kindOf(item.kind).gapRule && room.toUpperCase() === other.room.toUpperCase() &&
      (minutes(item.from) - minutes(other.to) === 30 || minutes(other.from) - minutes(item.to) === 30)) {
      return 'lone_gap';
    }
  }
}

export function createPlanner({ rbs, now = Date.now }) {
  const plans = new Map(); // plan id -> { items, at }. Used once.

  async function prepare({ items }, { progress = () => {}, signal } = {}) {
    // Bookings awaiting approval are in their own list, and still take up the time.
    const held = [];
    for (const filter of ['upcoming', 'pending']) held.push(...(await rbs('bookings', { filter })).bookings);
    const accepted = [];
    const weeks = new Map();
    const results = [];
    for (const [index, item] of items.entries()) {
      signal?.throwIfAborted();
      await progress(index, items.length);
      const { date, from, to } = item;
      const slots = halfHours(from, to);
      const skip = (status, extra) => results.push({ date, from, to, status, ...extra });
      if (!slots) { skip('invalid_time'); continue; }
      if (held.some(row => overlaps(row, item))) { skip('already_have_a_booking_then'); continue; }
      const tried = [];
      let chosen;
      for (const room of item.rooms) {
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
          tried.push({ room, reason: answer.verdict !== 'ok' ? answer.reason ?? 'unknown' : 'capacity' });
          continue;
        }
        // Each kind is counted on its own; RBS reports the allowance that applies.
        const week = weekOf(date);
        const key = week + (withKind(item.kind).kind ?? '');
        const used = weeks.get(key) ?? { week_of: week, ...withKind(item.kind), allowance_minutes: answer.credits_minutes, planned_minutes: 0 };
        weeks.set(key, used);
        const length = slots.length * 30;
        if (used.planned_minutes + length > (used.allowance_minutes ?? Infinity)) {
          tried.push({ room, reason: 'over_weekly_allowance' });
          break;
        }
        used.planned_minutes += length;
        chosen = { date, from, to, room: answer.room ?? room.toUpperCase(), slots,
          attendees: item.attendees, purpose: item.purpose, ...withKind(item.kind) };
        break;
      }
      if (chosen) {
        accepted.push(chosen);
        skip('ok', { room: chosen.room, ...(tried.length && { tried }) });
      } else {
        skip('cannot', { tried });
      }
    }
    const summary = { items: results, weeks: [...weeks.values()], booked: false };
    if (!accepted.length) return { ...summary, note: 'Nothing here can be booked.' };
    const id = randomUUID().slice(0, 8);
    plans.set(id, { items: accepted, at: now() });
    return { plan_id: id, expires_in_minutes: PLAN_MS / 60_000, will_book: accepted.map(line), ...summary,
      note: 'Nothing is booked yet. Show the user will_book and what was left out, and wait for their yes.' };
  }

  async function book({ plan_id: id, bookings }, { progress = () => {}, signal } = {}) {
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
    return each(plan.items, line, async ({ date, room, slots, attendees, purpose, kind }) => {
      const answer = await rbs('book', { room, date, slots, attendees, purpose, ...withKind(kind) });
      return { status: answer.status, reason: answer.reason };
    }, { progress, signal });
  }

  async function cancel({ bookings, reason }, { progress = () => {}, signal } = {}) {
    const held = [];
    for (const filter of ['upcoming', 'pending']) held.push(...(await rbs('bookings', { filter })).bookings);
    const name = wanted => `${wanted.date} ${wanted.time} ${wanted.room} [${wanted.booking_id}]`;
    return each(bookings, name, async wanted => {
      // What the user was shown must be what that booking number really is.
      const real = held.find(row => row.bookingId === wanted.booking_id);
      if (!real) return { status: 'refused', reason: 'not_found' };
      if (['room', 'date', 'time'].some(key => real[key] !== wanted[key])) {
        return { status: 'refused', reason: 'details_do_not_match' };
      }
      const answer = await rbs('cancel', { bookingId: wanted.booking_id, reason });
      return { status: answer.status, reason: answer.reason, state: answer.state };
    }, { progress, signal });
  }

  // One at a time. Stops at the first unclear outcome: it must be checked by a person first.
  async function each(items, name, act, { progress, signal }) {
    const results = [];
    let stopped;
    for (const [index, item] of items.entries()) {
      if (stopped || signal?.aborted) {
        results.push({ item: name(item), status: 'not_attempted' });
        continue;
      }
      await progress(index, items.length);
      let outcome;
      try {
        outcome = await act(item);
      } catch (error) {
        outcome = { status: wasNotSent(error) ? 'not_sent' : 'unconfirmed', reason: error.code ?? 'FAILED' };
        stopped = STOP.has(error.code);
      }
      results.push({ item: name(item), ...outcome });
      if (outcome.status === 'unconfirmed') stopped = true;
    }
    return { results, ...(results.some(result => result.status === 'unconfirmed') && {
      note: 'One outcome is unclear. Do not retry it. Ask the user to check their bookings in RBS.' }) };
  }

  return { prepare, book, cancel };
}
