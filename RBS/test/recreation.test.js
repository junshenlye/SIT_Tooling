// Badminton courts and pool tables, against fakes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPlanner } from '../mcp/plan.js';
import { actions } from '../core/actions.js';
import { searchRooms } from '../core/portal.js';
import { describe } from '../core/rooms.js';
import { readOverview } from '../core/overview.js';
import { earliestDay } from '../core/earliest.js';
import { createBot } from '../telegram/bot.js';
import { today } from '../shared/time.js';
import { shortNames } from '../shared/rooms.js';

const date = today(new Date(Date.now() + 3 * 86_400_000));
const court = 'Badminton Court 1';

test('discussion room requests are unchanged; other kinds are named', () => {
  const window = { date, from: '14:00', to: '15:00' };
  assert.ok(!('kind' in actions.find(window).query));
  assert.ok(!('kind' in actions.find({ ...window, kind: 'room' }).query));
  assert.equal(actions.find({ ...window, kind: 'badminton' }).query.kind, 'badminton');
  assert.throws(() => actions.find({ ...window, kind: 'jetski' }), { code: 'INVALID_KIND' });
});

test('court names may have spaces; room codes may not', () => {
  assert.equal(actions.check({ room: court, date, slots: ['18:00'], kind: 'badminton' }).query.room, court.toUpperCase());
  assert.throws(() => actions.check({ room: court, date, slots: ['18:00'] }), { code: 'INVALID_ROOM' });
  assert.throws(() => actions.check({ room: 'a|b', date, slots: ['18:00'], kind: 'pool' }), { code: 'INVALID_ROOM' });
});

test('each kind searches RBS with its own type and word', async () => {
  const sent = [];
  const page = { evaluate: async (_, { data }) => { sent.push(data); return { body: '[]' }; } };
  const window = { date, from: '14:00', to: '15:00' };
  for (const kind of [undefined, 'badminton', 'pool']) await searchRooms(page, { ...window, kind });
  assert.deepEqual(sent.map(data => [data.ResourceType, data.Search]),
    [['Discussion Room', ''], ['Sports & Recreational', 'Badminton Court'], ['Sports & Recreational', 'Cue Zone Pool']]);
});

test('half hours outside a court\'s opening hours are closed; a hole inside them is unread', async () => {
  const page = { evaluate: async (fn, arg) => {
    if (typeof arg === 'string') return ['07:30', '08:30'].map(start => ({ id: 'a', start, status: 1 }));
    if (arg.path === '/SRB001/SearchSRB001List') return { body: JSON.stringify([{ RSRC_ID: 'a', RSRC_NAME: court, IS_PERMITTED: true, IS_BOOKABLE: true }]) };
    return { body: '[]' };
  } };
  const result = await readOverview(page, { kind: 'badminton', date, from: '07:00', to: '09:30' });
  assert.deepEqual(result.rooms[0].cells, ['closed', 'free', 'unknown', 'free', 'closed']);
});

test('a court is labelled by its name, without the unit number', () => {
  assert.deepEqual(shortNames([{ room: 'E5-04-002 Badminton Court 10' }, { room: 'E5-04-007 Cue Zone Pool 3' },
    { room: 'E6-04-05-DR303' }]), ['Badminton Court 10', 'Cue Zone Pool 3', 'L4 DR303']);
});

test('courts are grouped under their kind, not split on dashes', () => {
  assert.equal(describe({ RSRC_NAME: 'SR-Court 2' }, 'badminton').building, 'Badminton');
  assert.equal(describe({ RSRC_NAME: 'E2-01-01-DR1' }).building, 'E2');
});

test('a plan sends the kind, says it in the line shown, and has no lone-gap rule for courts', async () => {
  const calls = [];
  const planner = createPlanner({ rbs: async (route, body) => {
    calls.push([route, body]);
    return { bookings: [], verdict: 'ok', status: 'booked' };
  } });
  const item = { date, rooms: [court], attendees: 4, purpose: 'Recreation', kind: 'badminton' };
  const plan = await planner.prepare({ items: [
    { ...item, from: '18:00', to: '19:00' }, { ...item, from: '19:30', to: '20:30' }] });
  assert.equal(plan.will_book.length, 2);
  assert.match(plan.will_book[0], /BADMINTON COURT 1 \(Badminton, 4 people, Recreation\)/);
  await planner.book({ plan_id: plan.plan_id, bookings: plan.will_book });
  assert.deepEqual(calls.filter(([route]) => route !== 'bookings').map(([route, body]) => [route, body.kind]),
    [['check', 'badminton'], ['check', 'badminton'], ['book', 'badminton'], ['book', 'badminton']]);
});

function setup(name = court, answer = { verdict: 'ok' }) {
  const sent = [];
  const calls = [];
  const starts = Array.from({ length: 30 }, (_, i) => `${String(7 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
  const rbs = async (route, body) => {
    calls.push([route, body]);
    if (route === 'earliest') return { earliest: '2026-12-19', notice_days: 3 };
    if (route === 'bookings') return { bookings: body.filter === 'pending' ?
      [{ bookingId: 'PEND0001', room: 'E5-04-002 Badminton Court 4', date: '21 Dec 2026', time: '10:00-11:00', status: 'Pending Approval' }] : [] };
    if (route === 'check') return answer;
    if (route === 'book') return { status: 'booked', state: 'Confirmed' };
    return { status: 'complete', date: body.date, starts, images: [{ building: 'Badminton', image: 'eA==' }],
      rooms: [{ room: name, building: 'Badminton', capacity: 4,
        cells: starts.map(start => start === '19:00' ? 'taken' : 'free') }] };
  };
  const handle = createBot({ userId: 1, rbs, now: () => new Date('2026-12-16T02:05:00Z'),
    telegram: async (method, body) => { sent.push({ method, ...body }); return { message_id: 7 }; } });
  const chat = { id: 1, type: 'private' };
  const screen = () => sent.findLast(entry => entry.reply_markup);
  const buttons = () => screen().reply_markup.inline_keyboard.flat();
  return { sent, calls, screen, buttons,
    say: text => handle({ message: { text, from: { id: 1 }, chat } }),
    press: async label => {
      const found = buttons().find(entry => entry.text === label || (label instanceof RegExp && label.test(entry.text)));
      assert.ok(found, `no button ${label}`);
      assert.ok(buttons().every(entry => Buffer.byteLength(entry.callback_data ?? '') <= 64), 'buttons fit Telegram');
      await handle({ callback_query: { id: 'q', data: found.callback_data, from: { id: 1 },
        message: { message_id: 7, photo: screen().method === 'sendPhoto' ? [{}] : undefined, chat } } });
    } };
}

test('/book offers every kind of facility without touching RBS', async () => {
  const bot = setup();
  await bot.say('/book');
  assert.deepEqual(bot.buttons().map(entry => entry.text),
    ['📚 Discussion room', '📖 Library room', '💃 Dance studio', '🏅 Sports & recreation', '🧪 Labs', 'My bookings']);
  await bot.press('🏅 Sports & recreation');
  assert.deepEqual(bot.buttons().map(entry => entry.text),
    ['🏸 Badminton', '🎱 Pool table', '🎾 Tennis', '🏀 Multi-purpose court or hall', '🎯 Darts room', '« Menu']);
  assert.equal(bot.calls.length, 0);
});

test('only days RBS will take are offered, asked once a day', async () => {
  const bot = setup();
  await bot.say('/pool');
  assert.match(bot.screen().text, /3 days' notice for this. First day you can book: Sat 19 Dec/);
  const days = bot.buttons().filter(entry => /^d\|/.test(entry.callback_data));
  assert.equal(days.length, 21);
  assert.equal(days[0].callback_data, 'd|2026-12-19~p');
  assert.ok(!bot.buttons().some(entry => ['Today', 'Thu 17 Dec', 'Fri 18 Dec'].includes(entry.text)));
  await bot.say('/pool');
  assert.equal(bot.calls.filter(([route]) => route === 'earliest').length, 1);
});

test('/booking opens your bookings', async () => {
  const bot = setup();
  await bot.say('/booking');
  assert.match(bot.screen().reply_markup ? bot.sent.findLast(entry => /Court 4/.test(entry.text))?.text ?? '' : '', /Pending Approval/);
});

for (const name of [court, 'Sports and Recreation Centre Badminton Court Number 12']) {
  test(`badminton from day to booked: ${name}`, async () => {
    const bot = setup(name);
    await bot.say('/badminton');
    await bot.press('Mon 21 Dec');
    assert.deepEqual(bot.calls.find(([route]) => route === 'overview'), ['overview',
      { date: '2026-12-21', kind: 'badminton', from: '07:00', to: '22:00', only: 'Badminton' }]);
    await bot.press(name);
    await bot.press('18:00');
    await bot.press('18:30');
    await bot.press('Confirm 1 h');
    assert.deepEqual(bot.calls.at(-1), ['check',
      { room: name, date: '2026-12-21', kind: 'badminton', slots: ['18:00', '18:30'] }]);
    await bot.press('4');
    await bot.press('📌 Book · Recreation');
    assert.deepEqual(bot.calls.find(([route]) => route === 'book')[1],
      { room: name, date: '2026-12-21', kind: 'badminton', slots: ['18:00', '18:30'], attendees: 4, purpose: 'Recreation' });
    assert.ok(bot.sent.some(entry => /✅ BOOKED/.test(entry.text)));
  });
}

test('a court may be booked leaving a lone half hour', async () => {
  const bot = setup();
  await bot.say('/badminton');
  await bot.press('Mon 21 Dec');
  await bot.press(court);
  await bot.press('18:00');
  assert.doesNotMatch(bot.screen().text, /lone/);
  assert.ok(bot.buttons().some(entry => entry.text === 'Confirm 30 min'));
});

test('too little notice is explained, with no way to book', async () => {
  const bot = setup(court, { verdict: 'refused', reason: 'notice', value: '3' });
  await bot.say('/badminton');
  await bot.press('Mon 21 Dec');
  await bot.press(court);
  await bot.press('18:00');
  await bot.press('Confirm 30 min');
  assert.match(bot.screen().text, /at least 3 working day/);
  assert.ok(!bot.buttons().some(entry => /^\d$|Book ·/.test(entry.text)));
});

test('a button for a long name from before a restart goes to the menu, not to another court', async () => {
  const before = setup('Sports and Recreation Centre Badminton Court Number 12');
  await before.say('/badminton');
  await before.press('Mon 21 Dec');
  const old = before.buttons().find(entry => /^r\|/.test(entry.callback_data)).callback_data;
  const sent = [];
  const handle = createBot({ userId: 1, rbs: async () => { throw new Error('should not ask RBS'); },
    now: () => new Date('2026-12-16T02:05:00Z'),
    telegram: async (method, body) => { sent.push(body); return { message_id: 7 }; } });
  await handle({ callback_query: { id: 'q', data: old, from: { id: 1 }, message: { message_id: 7, chat: { id: 1, type: 'private' } } } });
  assert.ok(sent.some(body => body.text === 'What do you want to book?'));
});

// What RBS would answer on each day after 16 Dec: 'full', 'notice', or 'ok'.
const rbsDays = days => ({ evaluate: async (fn, arg) => {
  if (typeof arg === 'string') return rbsDays.free ? [{ id: 'a', start: '10:00', status: 1 }] : [{ id: 'a', start: '10:00', status: 3 }];
  if (arg.path === '/SRB001/SearchSRB001List') {
    rbsDays.day = arg.data.SearchDate;
    rbsDays.free = days[rbsDays.day] !== 'full';
    return { body: JSON.stringify([{ RSRC_ID: 'a', RSRC_NAME: court, IS_PERMITTED: true, IS_BOOKABLE: true }]) };
  }
  if (arg.path === '/SRB001/GetTimeSlotListByresidNdatetime') return { body: JSON.stringify([{ SLT_Time: '1000', SLT_STATUS: 1 }]) };
  if (arg.path === '/SRB001/CheckSingleBookingRule') return { body: JSON.stringify(
    days[rbsDays.day] === 'notice' ? { _ret: 'CheckMinBookingPeriod', checkMinBkgPeriodVal: 3 } : { _ret: 'true' }) };
  return { body: '[]' };
} });
const morning = new Date('2026-12-16T02:05:00Z');
for (const [name, days, expected] of [
  ['refused until the 19th', { '16 Dec 2026': 'notice', '17 Dec 2026': 'notice', '18 Dec 2026': 'notice' }, '2026-12-19'],
  ['nearer days are full, one later day is refused', { '16 Dec 2026': 'full', '17 Dec 2026': 'notice', '18 Dec 2026': 'full' }, '2026-12-19'],
  ['refused beyond the notice period', { '16 Dec 2026': 'notice', '17 Dec 2026': 'notice', '18 Dec 2026': 'notice', '19 Dec 2026': 'notice', '20 Dec 2026': 'full' }, '2026-12-20'],
  ['no notice needed', {}, '2026-12-16'],
]) {
  test(`first bookable day: ${name}`, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: morning.getTime() });
    assert.equal((await earliestDay(rbsDays(days), { kind: 'badminton' }, morning)).earliest, expected);
  });
}
