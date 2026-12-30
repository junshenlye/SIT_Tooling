import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RbsError } from '../shared/config.js';
import { createPlanner, repeatDates } from '../mcp/plan.js';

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

test('a repeat gives exactly the wanted weekdays, across a month and a year end', () => {
  assert.deepEqual(repeatDates('2026-12-29', { until: '2027-01-07', weekdays: ['Tue', 'Thu'], except: ['2026-12-31'] }),
    ['2026-12-29', '2027-01-05', '2027-01-07']);
  assert.deepEqual(repeatDates('2027-03-29', { until: '2027-04-12' }), ['2027-03-29', '2027-04-05', '2027-04-12']);
  assert.throws(() => repeatDates('2027-02-28', { until: '2027-02-30' }), { code: 'INVALID_PLAN' });
  assert.throws(() => repeatDates('2027-03-01', { until: '2099-01-01' }), { code: 'INVALID_PLAN' });
});

test('more than 20 bookings, or none, is refused without touching RBS', async () => {
  let asked = 0;
  const planner = createPlanner({ rbs: async () => { asked++; return { bookings: [] }; } });
  const daily = { weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] };
  const wanted = item('2027-03-01', '10:00', '11:00');
  await assert.rejects(planner.prepare({ items: [{ ...wanted, repeat: { ...daily, until: '2027-03-21' } }] }),
    { code: 'INVALID_PLAN', message: /21 bookings/ });
  await assert.rejects(planner.prepare({ items: [{ ...wanted, repeat: { until: '2027-02-01' } }] }),
    { code: 'INVALID_PLAN', message: /0 dates/ });
  assert.equal(asked, 0);
});

test('repeated items name their weekday, and the allowance is spent in the order given', async () => {
  const plan = await setup().planner.prepare({ items: [
    { ...item('2027-03-02', '10:00', '11:00'), repeat: { until: '2027-03-04', weekdays: ['Tue', 'Thu'] } },
    item('2027-03-01', '10:00', '11:00'), // Earlier in the week, but less important.
  ] });
  assert.deepEqual(plan.items.map(entry => [entry.weekday, entry.status]),
    [['Tue', 'ok'], ['Thu', 'ok'], ['Mon', 'cannot']]);
  assert.deepEqual(plan.weeks, [{ week_of: '2027-03-01', allowance_minutes: 120, planned_minutes: 120, left_minutes: 0 }]);
});

test('a week RBS refused for credits still says what is left', async () => {
  const plan = await setup({ check: () => ({ verdict: 'refused', reason: 'credits', credits_minutes: 30 }) })
    .planner.prepare({ items: [item('2027-03-01', '10:00', '11:00')] });
  assert.deepEqual(plan.weeks, [{ week_of: '2027-03-01', allowance_minutes: 30, planned_minutes: 0, left_minutes: 30 }]);
});

function searching(found, check) {
  const calls = [];
  const planner = createPlanner({ rbs: async (route, input) => {
    calls.push([route, input]);
    if (route === 'bookings') return { bookings: [] };
    if (route === 'find') return found;
    return check?.(input) ?? { verdict: 'ok' };
  } });
  return { planner, calls };
}
const anyRoom = (date, extra) => ({ date, from: '10:00', to: '11:00', attendees: 3, ...extra });

test('without rooms, the best ranked free room that passes the check is picked', async () => {
  const ranked = ['E2-05-01-DR1', 'E2-05-02-DR2', 'E2-06-01-DR3', 'E2-07-01-DR4', 'E1-01-01-DR5', 'E3-01-01-DR6'];
  const bot = searching({ status: 'complete', rooms: ranked.map((room, i) => ({ room, capacity: i ? 6 : 2 })) },
    input => input.room === ranked[1] ? { verdict: 'refused', reason: 'taken' } : undefined);
  const plan = await bot.planner.prepare({ items: [anyRoom('2027-03-01', { near: 'E2-05-01-LT1', buildings: ['E2', 'E1'] })] });
  assert.equal(plan.items[0].room, ranked[2]);
  assert.deepEqual(bot.calls.find(([route]) => route === 'find')[1],
    { date: '2027-03-01', from: '10:00', to: '11:00', near: 'E2-05-01-LT1', buildings: ['E2', 'E1'] });
  // The first room is too small, so it is not one of those tried.
  assert.deepEqual(bot.calls.filter(([route]) => route === 'check').map(([, body]) => body.room), ranked.slice(1, 3));
  assert.match(plan.will_book[0], /E2-06-01-DR3 \(3 people, Study discussion\)/);
});

test('only five found rooms are tried, and no free room says whether the search was complete', async () => {
  const rooms = Array.from({ length: 8 }, (_, i) => ({ room: `E2-01-01-DR${i}`, capacity: 6 }));
  const busy = searching({ status: 'complete', rooms }, () => ({ verdict: 'refused', reason: 'taken' }));
  assert.equal((await busy.planner.prepare({ items: [anyRoom('2027-03-01')] })).items[0].tried.length, 5);
  const none = await searching({ status: 'partial', rooms: [] }).planner.prepare({ items: [anyRoom('2027-03-01')] });
  assert.deepEqual([none.items[0].status, none.items[0].reason, none.items[0].search],
    ['cannot', 'no_room_free', 'partial']);
});

test('one failed read loses that item only', async () => {
  for (const code of ['TIMEOUT', 'UNVERIFIED', 'UNEXPECTED_RESPONSE']) {
    const bot = setup({ check: input => {
      if (input.date === '2027-03-09') throw new RbsError(code, 'slow');
    } });
    const plan = await bot.planner.prepare({ items: [item('2027-03-01', '10:00', '11:00'),
      item('2027-03-09', '10:00', '11:00'), item('2027-03-15', '10:00', '11:00')] });
    assert.deepEqual(plan.items.map(entry => entry.status), ['ok', 'not_checked', 'ok'], code);
    assert.equal(plan.will_book.length, 2);
  }
});

test('when RBS is down or sign-in is blocked, the rest are not checked and what passed is kept', async () => {
  for (const code of ['PORTAL_UNAVAILABLE', 'LOGIN_BLOCKED', 'BUSY']) {
    const bot = setup({ check: input => {
      if (input.date === '2027-03-09') throw new RbsError(code, 'no');
    } });
    const plan = await bot.planner.prepare({ items: [item('2027-03-01', '10:00', '11:00'),
      item('2027-03-09', '10:00', '11:00'), item('2027-03-15', '10:00', '11:00')] });
    assert.deepEqual(plan.items.map(entry => entry.status), ['ok', 'not_checked', 'not_checked'], code);
    assert.equal(plan.items[2].reason, code);
    assert.equal(plan.will_book.length, 1);
    assert.equal(bot.sent('check').length, 2);
  }
});

test('an unclear booking blocks that time, also in a plan made before it', async () => {
  let fail = true;
  const bot = setup({ book: () => (fail ? { status: 'unconfirmed' } : { status: 'booked' }) });
  const first = await bot.planner.prepare({ items: [item('2027-03-01', '10:00', '11:00')] });
  const older = await bot.planner.prepare({ items: [item('2027-03-01', '10:30', '11:30', ['B-2']),
    item('2027-03-02', '10:00', '11:00')] });
  await bot.planner.book({ plan_id: first.plan_id, bookings: first.will_book });
  fail = false;
  const { results } = await bot.planner.book({ plan_id: older.plan_id, bookings: older.will_book });
  assert.deepEqual(results.map(result => result.reason ?? result.status), ['unconfirmed_earlier', 'booked']);
  const again = await bot.planner.prepare({ items: [item('2027-03-01', '09:00', '10:30', ['C-3'])] });
  assert.equal(again.items[0].status, 'unconfirmed_earlier');
  assert.equal(bot.sent('book').length, 2);
});

test('an unclear cancellation is not sent again, nor is a booking listed twice', async () => {
  const bot = setup({ cancel: () => ({ status: 'unconfirmed' }) });
  const { bookingId: booking_id, room, date, time } = held;
  const bookings = [{ booking_id, room, date, time }];
  await bot.planner.cancel({ reason: 'Plans changed', bookings });
  const again = await bot.planner.cancel({ reason: 'Plans changed', bookings });
  assert.equal(again.results[0].reason, 'unconfirmed_earlier');
  assert.equal(bot.sent('cancel').length, 1);
  const other = setup();
  const twice = await other.planner.cancel({ reason: 'Plans changed', bookings: [...bookings, ...bookings] });
  assert.deepEqual(twice.results.map(result => result.reason ?? result.status), ['cancelled', 'listed_twice']);
  assert.equal(other.sent('cancel').length, 1);
});

test('two plans prepared together cannot both book the same time', async () => {
  const bot = setup();
  const first = await bot.planner.prepare({ items: [item('2026-12-07', '10:00', '11:00')] });
  const second = await bot.planner.prepare({ items: [item('2026-12-07', '10:30', '11:30', ['B-2'])] });
  await bot.planner.book({ plan_id: first.plan_id, bookings: first.will_book });
  const { results } = await bot.planner.book({ plan_id: second.plan_id, bookings: second.will_book });
  assert.deepEqual([results[0].status, results[0].reason], ['not_sent', 'already_have_a_booking_then']);
  assert.equal(bot.sent('book').length, 1);
});
