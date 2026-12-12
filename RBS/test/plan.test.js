import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RbsError } from '../shared/config.js';
import { createPlanner } from '../mcp/plan.js';

const item = (date, from, to, rooms = ['E6-04-05-DR303']) =>
  ({ date, from, to, rooms, attendees: 3, purpose: 'Exam revision' });
const held = { bookingId: 'BKG00000001', room: 'E2-03-08-DR210', date: '11 Dec 2026', time: '15:00-16:00',
  cancellable: true };

function setup({ check, book, cancel } = {}) {
  const calls = [];
  const rbs = async (route, input) => {
    calls.push([route, input]);
    if (route === 'bookings') return { bookings: input.filter === 'upcoming' ? [held] : [] };
    if (route === 'check') return check?.(input) ?? { verdict: 'ok', credits_minutes: 120 };
    if (route === 'book') return book?.(input) ?? { status: 'booked' };
    return cancel?.(input) ?? { status: 'cancelled' };
  };
  const clock = { now: 0 };
  const sent = route => calls.filter(([name]) => name === route);
  return { planner: createPlanner({ rbs, now: () => clock.now }), clock, sent };
}

test('preparing falls back to the next room, keeps within each week, and books nothing', async () => {
  const bot = setup({ check: input => input.room === 'A-1' ? { verdict: 'refused', reason: 'taken' } : undefined });
  const plan = await bot.planner.prepare({ items: [
    item('2026-12-07', '10:00', '11:00', ['A-1', 'B-2']),
    item('2026-12-08', '10:00', '11:00'),
    item('2026-12-09', '10:00', '10:30'), // That week's 120 minutes are used up.
    item('2026-12-14', '10:00', '11:00'), // A new week.
    item('2026-12-11', '15:30', '16:30'), // Already booked elsewhere then.
  ] });
  assert.deepEqual(plan.items.map(entry => entry.status), ['ok', 'ok', 'cannot', 'ok', 'already_have_a_booking_then']);
  assert.equal(plan.items[0].room, 'B-2');
  assert.equal(plan.items[2].tried[0].reason, 'over_weekly_allowance');
  assert.equal(plan.will_book[0], 'Mon 2026-12-07 10:00-11:00 B-2 (3 people, Exam revision)');
  assert.equal(bot.sent('book').length, 0);
});

test('two wanted times may not overlap or strand a half hour between them', async () => {
  const plan = await setup().planner.prepare({ items: [
    item('2026-12-07', '10:00', '11:00'), item('2026-12-07', '11:30', '12:00'),
    item('2026-12-07', '10:30', '11:00', ['B-2']),
  ] });
  assert.deepEqual(plan.items.map(entry => entry.tried?.[0].reason), [undefined, 'lone_gap', 'overlaps_in_plan']);
});

test('a room too small for the group is not planned', async () => {
  const bot = setup({ check: () => ({ verdict: 'ok', capacity: 2 }) });
  const plan = await bot.planner.prepare({ items: [item('2026-12-07', '10:00', '11:00')] });
  assert.equal(plan.items[0].tried[0].reason, 'capacity');
  assert.equal(plan.plan_id, undefined);
});

test('books only the exact lines that were shown, and only once', async () => {
  const bot = setup();
  const plan = await bot.planner.prepare({ items: [item('2026-12-07', '10:00', '11:00')] });
  const input = { plan_id: plan.plan_id, bookings: plan.will_book };
  await assert.rejects(bot.planner.book({ ...input, bookings: ['something else'] }), { code: 'PLAN_MISMATCH' });
  assert.equal((await bot.planner.book(input)).results[0].status, 'booked');
  await assert.rejects(bot.planner.book(input), { code: 'PLAN_EXPIRED' });
  assert.deepEqual(bot.sent('book').map(([, body]) => body.slots), [['10:00', '10:30']]);
});

test('an old plan cannot be booked', async () => {
  const bot = setup();
  const plan = await bot.planner.prepare({ items: [item('2026-12-07', '10:00', '11:00')] });
  bot.clock.now += 16 * 60_000;
  await assert.rejects(bot.planner.book({ plan_id: plan.plan_id, bookings: plan.will_book }), { code: 'PLAN_EXPIRED' });
  assert.equal(bot.sent('book').length, 0);
});

test('stops after an unclear outcome', async () => {
  const bot = setup({ book: () => { throw new RbsError('TIMEOUT', 'slow'); } });
  const plan = await bot.planner.prepare({ items: [item('2026-12-07', '10:00', '11:00'),
    item('2026-12-08', '10:00', '11:00')] });
  const { results, note } = await bot.planner.book({ plan_id: plan.plan_id, bookings: plan.will_book });
  assert.deepEqual(results.map(result => result.status), ['unconfirmed', 'not_attempted']);
  assert.match(note, /Do not retry/);
  assert.equal(bot.sent('book').length, 1);
});

test('cancels only a booking whose details match what was shown', async () => {
  const bot = setup();
  const { bookingId: booking_id, room, date, time } = held;
  const right = { booking_id, room, date, time };
  const { results } = await bot.planner.cancel({ reason: 'Not going', bookings: [
    { ...right, time: '09:00-10:00' }, { ...right, booking_id: 'BKG99999999' }, right] });
  assert.deepEqual(results.map(result => result.reason ?? result.status),
    ['details_do_not_match', 'not_found', 'cancelled']);
  assert.deepEqual(bot.sent('cancel').map(([, body]) => body), [{ bookingId: booking_id, reason: 'Not going' }]);
});
