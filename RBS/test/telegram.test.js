import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClient } from '../client/index.js';
import { RbsError } from '../shared/config.js';
import { createSession } from '../core/session.js';
import { today } from '../shared/time.js';
import { createHttpServer } from '../server/http.js';
import { createService } from '../server/service.js';
import { createBot } from '../telegram/bot.js';
import { fakeSit } from './helpers/fake-sit.js';

const owner = 111;
const now = () => new Date('2026-12-05T06:05:00Z'); // 14:05 in Singapore
// 07:00 to 22:00. DR303 is booked 15:00-16:00; the E2 room is booked all day.
const starts = Array.from({ length: 30 }, (_, i) =>
  `${String(7 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
const room = (name, cell) => ({ room: name, building: name.split('-')[0], capacity: 8, cells: starts.map(cell) });
const reading = date => ({ status: 'complete', date, starts, checked_at: '2026-12-05T06:05:00Z',
  rooms: [room('E2-03-07-DR209', () => 'taken'),
    room('E6-04-05-DR303', start => start === '15:00' || start === '15:30' ? 'taken' : 'free')],
  images: [{ building: 'E2', image: 'ZTI=' }, { building: 'E6', image: 'ZTY=' }] });
const overviews = async (route, body) => reading(body.date);

function setup(rbs = overviews) {
  const sent = [];
  const calls = [];
  const telegram = async (method, body) => { sent.push({ method, ...body }); return { message_id: 7 }; };
  const reports = [];
  const handle = createBot({ telegram, userId: owner, now, report: error => reports.push(error.message),
    rbs: async (route, body) => { calls.push([route, body]); return rbs(route, body); } });
  const say = (text, from = owner, type = 'private') =>
    handle({ message: { text, from: { id: from }, chat: { id: from, type } } });
  const tap = (data, photo) => handle({ callback_query: { id: 'q', data, from: { id: owner },
    message: { message_id: 7, photo, chat: { id: owner, type: 'private' } } } });
  const last = () => sent.at(-1);
  const buttons = () => last().reply_markup.inline_keyboard.flat();
  return { sent, calls, reports, say, tap, last, buttons };
}

test('never replies to strangers, and says why on the console', async () => {
  const bot = setup();
  await bot.say('/day', 222);
  await bot.say('/day', 222, 'group');
  assert.equal(bot.sent.length + bot.calls.length, 0);
  assert.match(bot.reports[0], /222.*TELEGRAM_USER_ID/);
});

test('tells the owner to use a private chat, without touching RBS from a group', async () => {
  const bot = setup();
  await bot.say('hello', owner, 'group');
  await bot.say('/day', owner, 'group');
  assert.equal(bot.calls.length, 0);
  assert.equal(bot.sent.length, 1);
  assert.match(bot.last().text, /private chat/);
});

test('retired commands just show the day picker, without touching RBS', async () => {
  const bot = setup();
  for (const command of ['/start', '/day', '/find', '/now']) {
    await bot.say(command);
    assert.match(bot.last().text, /Which day/);
  }
  assert.equal(bot.calls.length, 0);
});

test('ticking half hours then Confirm asks RBS, and books nothing', async () => {
  const bot = setup(async (route, body) => route === 'check' ?
    { verdict: 'ok', credits_minutes: 240 } : reading(body.date));
  const press = async (label, photo) => {
    const choice = bot.buttons().find(entry => entry.text === label);
    assert.ok(choice, `no button "${label}"`);
    assert.ok(bot.buttons().every(entry => Buffer.byteLength(entry.callback_data ?? '') <= 64));
    await bot.tap(choice.callback_data, photo);
  };
  await bot.say('/day');
  await press('Sun 6 Dec');
  const picture = bot.sent.findLast(entry => entry.method === 'sendPhoto');
  // The first building with free time is shown; only its free rooms get buttons.
  assert.equal(picture.photo.toString(), 'e6');
  assert.match(picture.caption, /E6: 1 of 1 rooms/);
  const rooms = picture.reply_markup.inline_keyboard.flat();
  assert.ok(!rooms.some(entry => entry.text === 'L3 DR209'));
  await bot.tap(rooms.find(entry => entry.text === 'L4 DR303').callback_data, [{}]);
  assert.equal(bot.sent.at(-1).method, 'deleteMessage', 'the picture is replaced, not left behind');
  const screen = () => bot.sent.findLast(entry => entry.text);
  const choose = async label => {
    const choice = screen().reply_markup.inline_keyboard.flat().find(entry => entry.text === label);
    assert.ok(choice, `no button "${label}"`);
    assert.ok(Buffer.byteLength(choice.callback_data) <= 64);
    await bot.tap(choice.callback_data);
  };
  assert.match(screen().text, /E6 · Level 4 · DR303 · 8 seats/);
  const grid = screen().reply_markup.inline_keyboard.flat();
  assert.equal(grid.filter(entry => /\d\d:\d\d$/.test(entry.text)).length, 30, 'the whole day on one screen');
  const booked = grid.find(entry => entry.text === '✖ 15:00');
  const before = bot.sent.length;
  await bot.tap(booked.callback_data);
  assert.deepEqual(bot.sent.slice(before).map(entry => entry.method), ['answerCallbackQuery']);
  assert.ok(!grid.some(entry => /Confirm/.test(entry.text)));
  await choose('07:00');
  await choose('07:30');
  await choose('13:00');
  await choose('13:30');
  assert.match(screen().text, /Selected: 07:00–08:00, 13:00–14:00 \(2 h\)/);
  await choose('✅ 13:00');
  assert.match(screen().text, /07:00–08:00, 13:30–14:00 \(90 min\)/);
  await choose('✅ 13:30');
  await choose('14:00');
  // 14:30 would be stranded between the choice and the 15:00 booking.
  assert.match(screen().text, /lone 30-minute gap/);
  await choose('14:30');
  assert.doesNotMatch(screen().text, /lone 30-minute gap/);
  assert.equal(bot.calls.length, 1, 'ticking does not ask RBS');
  await choose('Confirm 2 h');
  assert.deepEqual(bot.calls.at(-1), ['check',
    { room: 'E6-04-05-DR303', date: '2026-12-06', slots: ['07:00', '07:30', '14:00', '14:30'] }]);
  // Two separate blocks are allowed by RBS, but not bookable from here.
  assert.match(screen().text, /one unbroken block at a time[^]*Allowance left: 240 min/);
  await choose('« Change times');
  assert.match(screen().text, /Selected: 07:00–08:00, 14:00–15:00/);
});

// Ticks 07:00-08:00 and confirms, leaving the bot on the "how many people" screen.
const confirmed = async book => {
  const bot = setup(async (route, body) => route === 'check' ? { verdict: 'ok', credits_minutes: 240 } :
    route === 'book' ? book(body) : reading(body.date));
  await bot.tap('c|2026-12-06|E6-04-05-DR303|3');
  const button = label => bot.buttons().find(entry => entry.text.includes(label)).callback_data;
  return { ...bot, button, booked: () => bot.calls.filter(call => call[0] === 'book') };
};

test('booking takes a person-count tap and a Book tap, and one Book button books once', async () => {
  const bot = await confirmed(() => ({ status: 'booked', state: 'Confirmed' }));
  await bot.tap(bot.button('4'));
  assert.match(bot.last().text, /07:00–08:00[^]*4 people[^]*makes a real booking/);
  assert.equal(bot.booked().length, 0);
  const book = bot.button('Study discussion');
  assert.ok(Buffer.byteLength(book) <= 64);
  await Promise.all([bot.tap(book), bot.tap(book)]);
  assert.deepEqual(bot.booked(), [['book', { room: 'E6-04-05-DR303', date: '2026-12-06', slots: ['07:00', '07:30'],
    attendees: 4, purpose: 'Study discussion' }]]);
  assert.ok(bot.sent.some(entry => /✅ BOOKED/.test(entry.text)), 'the outcome is delivered despite the second tap');
  await bot.tap(book);
  assert.equal(bot.booked().length, 1);
  assert.match(bot.last().text, /already used or has expired/);
});

test('a booking that may or may not have happened is never reported as done or failed', async () => {
  for (const outcome of [() => ({ status: 'unconfirmed' }), () => { throw new RbsError('TIMEOUT', 'x'); },
    () => { throw new RbsError('SERVER_UNREACHABLE', 'x'); }]) {
    const bot = await confirmed(outcome);
    await bot.tap(bot.button('2'));
    await bot.tap(bot.button('Study'));
    assert.match(bot.last().text, /could not confirm[^]*will not retry/);
    assert.equal(bot.booked().length, 1);
  }
  const refused = await confirmed(() => ({ status: 'refused', reason: 'doublebooking' }));
  await refused.tap(refused.button('2'));
  await refused.tap(refused.button('Project'));
  assert.match(refused.last().text, /Not booked[^]*double booking/);
});

test('more than the weekly allowance cannot be confirmed', async () => {
  const bot = setup(async (route, body) => ({ ...reading(body.date), credits_minutes: 60 }));
  await bot.tap('d|2026-12-06');
  assert.match(bot.sent.findLast(entry => entry.caption).caption, /Allowance left: 60 min/);
  await bot.tap(`r|2026-12-06|E6-04-05-DR303|${(2 ** 2 - 1).toString(36)}`);
  assert.ok(bot.buttons().some(entry => entry.text === 'Confirm 1 h'));
  await bot.tap(`r|2026-12-06|E6-04-05-DR303|${(2 ** 3 - 1).toString(36)}`);
  assert.match(bot.last().text, /More than your allowance/);
  assert.ok(!bot.buttons().some(entry => /^Confirm/.test(entry.text)));
});

test('a refusal says why and offers no booking link; an unknown answer is not a yes', async () => {
  let answer = { verdict: 'refused', reason: 'credits' };
  const bot = setup(async (route, body) => route === 'check' ? answer : reading(body.date));
  await bot.tap('c|2026-12-06|E6-04-05-DR303|1');
  assert.match(bot.last().text, /❌ You do not have enough/);
  assert.ok(!bot.buttons().some(entry => entry.url));
  answer = { verdict: 'unknown' };
  await bot.tap('c|2026-12-06|E6-04-05-DR303|1');
  assert.match(bot.last().text, /cannot say/);
  assert.doesNotMatch(bot.last().text, /RBS allows/);
});

test('a ticked half hour that has since been booked is not sent to RBS', async () => {
  const bot = setup();
  await bot.tap(`c|2026-12-06|E6-04-05-DR303|${(2 ** 16).toString(36)}`); // 15:00 is booked.
  assert.match(bot.last().text, /no longer free/);
  assert.deepEqual(bot.calls.map(call => call[0]), ['overview']);
});

test('refresh reads RBS again', async () => {
  const bot = setup();
  await bot.tap('d|2026-12-06');
  await bot.tap('d|2026-12-06|E2');
  assert.equal(bot.calls.length, 1);
  await bot.tap('u|2026-12-06|E2');
  assert.equal(bot.calls.length, 2);
});

test('today is read from the next half hour and shows no passed times', async () => {
  const bot = setup();
  await bot.tap('r|2026-12-05|E6-04-05-DR303');
  assert.deepEqual(bot.calls[0][1], { date: '2026-12-05', from: '14:30', to: '22:00', only: 'E6' });
  const times = bot.buttons().map(entry => entry.text).filter(text => /\d\d:\d\d$/.test(text));
  assert.deepEqual(times.slice(0, 3), ['14:30', '✖ 15:00', '✖ 15:30']);
});

test('says when nothing could be checked or sign-in is blocked', async () => {
  const unverified = setup(async () => ({ status: 'unverified', rooms: [], images: [] }));
  await unverified.tap('d|2026-12-06');
  assert.match(unverified.last().text, /does NOT mean/);
  const down = setup(async () => { throw new RbsError('LOGIN_BLOCKED', 'x'); });
  await down.tap('my');
  assert.match(down.last().text, /blocked/);
});

test('tapping the same menu twice is not an error', async () => {
  const sent = [];
  const handle = createBot({ userId: owner, rbs: overviews, telegram: async (method, body) => {
    if (method === 'editMessageText' && sent.includes(body.text)) throw new Error('message is not modified');
    sent.push(body.text);
  } });
  const tap = { callback_query: { id: 'q', data: 'menu', from: { id: owner },
    message: { message_id: 7, chat: { id: owner, type: 'private' } } } };
  await handle(tap);
  await handle(tap);
  assert.ok(!sent.some(text => /went wrong/.test(text)));
});

test('a late answer does not replace the screen the user moved to', async () => {
  let release;
  const bot = setup(() => new Promise(resolve => { release = resolve; }));
  const first = bot.tap('my');
  await new Promise(resolve => setImmediate(resolve));
  await bot.tap('menu');
  release({ bookings: [] });
  await first;
  assert.match(bot.last().text, /Which day/);
});

test('a command sent during a search leaves no "Checking RBS" message behind', async () => {
  let release;
  const bot = setup(() => new Promise(resolve => { release = resolve; }));
  const first = bot.say('/bookings');
  await new Promise(resolve => setImmediate(resolve));
  await bot.say('/day');
  release({ bookings: [] });
  await first;
  assert.equal(bot.last().method, 'deleteMessage');
  assert.equal(bot.sent.filter(entry => entry.method === 'deleteMessage').length, 1);
});

test('a slow server is reported as a timeout, not as unreachable', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new DOMException('slow', 'TimeoutError'); });
  const call = createClient({ url: 'http://127.0.0.1:1', token: 'x' });
  await assert.rejects(call('find'), { code: 'TIMEOUT' });
});

const mine = { bookings: [
  { bookingId: 'BKG00000001', room: 'E6-04-05-DR303', date: '05 Dec 2026', time: '16:00-17:00',
    status: 'Confirmed', purpose: 'secret purpose', cancellable: true },
  { bookingId: 'BKG00000002', room: 'E2-03-07-DR209', date: '06 Dec 2026', time: '09:00-10:00',
    status: 'Confirmed', purpose: 'study', cancellable: false },
] };

test('cancelling takes a Cancel tap and a Yes tap, and one Yes cancels once', async () => {
  const bot = setup(async route => route === 'bookings' ? mine :
    { status: 'cancelled', state: 'Cancelled With Penalty' });
  await bot.say('/bookings');
  assert.doesNotMatch(bot.last().text, /secret purpose|BKG/);
  assert.deepEqual(bot.buttons().map(b => b.text), ['✖ Cancel 05 Dec 16:00 DR303', '« Days']);
  await bot.tap(bot.buttons()[0].callback_data);
  assert.match(bot.last().text, /Cancel this booking on RBS\?/);
  assert.equal(bot.calls.filter(([route]) => route === 'cancel').length, 0);
  const yes = bot.buttons()[0].callback_data;
  await Promise.all([bot.tap(yes), bot.tap(yes)]);
  await bot.tap(yes);
  assert.deepEqual(bot.calls.filter(([route]) => route === 'cancel').map(([, body]) => body),
    [{ bookingId: 'BKG00000001', reason: 'Plans changed' }]);
  assert.ok(bot.sent.some(entry => /✅ CANCELLED[\s\S]*Cancelled With Penalty/.test(entry.text)));
});

test('a cancellation that may or may not have happened is never reported as done or failed', async () => {
  const bot = setup(async route => {
    if (route === 'bookings') return mine;
    throw new RbsError('TIMEOUT', 'slow');
  });
  await bot.say('/bookings');
  await bot.tap(bot.buttons()[0].callback_data);
  await bot.tap(bot.buttons()[0].callback_data);
  assert.match(bot.last().text, /could not confirm whether this was cancelled/);
});

test('a choice that strands a lone half hour cannot be confirmed', async () => {
  const bot = setup();
  // DR303 is booked from 15:00. Ticking 14:00 leaves 14:30 on its own.
  await bot.tap(`r|2026-12-06|E6-04-05-DR303|${(2 ** 14).toString(36)}`);
  assert.match(bot.last().text, /lone 30-minute gap/);
  assert.ok(!bot.buttons().some(entry => /^Confirm/.test(entry.text)));
  await bot.tap(`r|2026-12-06|E6-04-05-DR303|${(2 ** 14 + 2 ** 15).toString(36)}`);
  assert.ok(bot.buttons().some(entry => entry.text === 'Confirm 1 h'));
});

test('reads one building at a time and reopens on the one looked at last', async () => {
  const bot = setup(async (route, body) => {
    const whole = reading(body.date);
    const building = body.only || 'E2';
    return { ...whole, buildings: ['E2', 'E6'], rooms: whole.rooms.filter(r => r.building === building),
      images: whole.images.filter(image => image.building === building) };
  });
  await bot.tap('d|2026-12-06');
  const first = bot.sent.findLast(entry => entry.method === 'sendPhoto');
  assert.ok(first.reply_markup.inline_keyboard.flat().some(entry => entry.text === 'E6'), 'the other building has a tab');
  await bot.tap('d|2026-12-06|E6', [{}]);
  await bot.tap('r|2026-12-06|E6-04-05-DR303', [{}]);
  await bot.tap('d|2026-12-06');
  assert.deepEqual(bot.calls.map(([, body]) => body.only), ['', 'E6']);
});

test('All buildings shows one big picture, and its tabs then need no new reading', async () => {
  const bot = setup(async (route, body) => ({ ...reading(body.date), buildings: ['E2', 'E6'], big: 'QUxM' }));
  await bot.tap('a|2026-12-06');
  const picture = bot.sent.findLast(entry => entry.method === 'sendPhoto');
  assert.equal(picture.photo.toString(), 'ALL');
  assert.match(picture.caption, /E2 0\/1, E6 1\/1/);
  await bot.tap('d|2026-12-06|E6', [{}]);
  assert.deepEqual(bot.calls.map(([, body]) => [body.big, body.only]), [[true, undefined]]);
});

test('the bot drives a real server and browser against the fake SIT', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sit-bot-'));
  const sit = fakeSit();
  const session = createSession({ prepare: sit.prepare, sessionFile: join(directory, 's.json'),
    blockFile: join(directory, 'b.json'),
    credentials: async () => ({ username: 'student@example.test', password: 'test-only-password' }) });
  const token = 'test-token-'.padEnd(40, 'x');
  const server = createHttpServer({ service: createService({ session }), token, bookToken: token });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.close(); await session.close(); await rm(directory, { recursive: true, force: true }); });
  const bot = setup(createClient({ url: `http://127.0.0.1:${server.address().port}`, token, bookToken: token }));
  const day = today(new Date(Date.now() + 2 * 86_400_000));
  await bot.tap(`d|${day}`);
  const picture = bot.sent.findLast(entry => entry.method === 'sendPhoto');
  assert.equal(picture.photo.subarray(1, 4).toString(), 'PNG');
  assert.match(picture.caption, /E2: 2 of 2 rooms/);
  await bot.tap(picture.reply_markup.inline_keyboard.flat()[0].callback_data, [{}]);
  const choose = async label => bot.tap(bot.sent.findLast(entry => entry.text)
    .reply_markup.inline_keyboard.flat().find(entry => entry.text === label).callback_data);
  await choose('14:00');
  await choose('Confirm 30 min');
  assert.match(bot.sent.findLast(entry => entry.text).text, /RBS allows this/);
  await choose('2');
  await choose('📌 Book · Study discussion');
  assert.match(bot.sent.findLast(entry => entry.text).text, /✅ BOOKED \(Confirmed\)/);
  assert.equal(sit.state.saves.length, 1);
  assert.equal(sit.state.passwords, 1);
});
