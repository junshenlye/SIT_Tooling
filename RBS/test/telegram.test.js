import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClient } from '../client/index.js';
import { RbsError } from '../core/config.js';
import { createSession } from '../core/session.js';
import { today } from '../core/time.js';
import { redactBody } from '../scripts/redact.js';
import { createHttpServer } from '../server/http.js';
import { createService } from '../server/service.js';
import { createBot } from '../telegram/bot.js';
import { fakeSit } from './helpers/fake-sit.js';

const owner = 111;
const now = () => new Date('2026-12-05T06:05:00Z'); // 14:05 in Singapore
const found = { status: 'complete', rooms: [{ room: 'W3-06-07-DR09', capacity: 8 }] };

function setup(rbs = async () => found) {
  const sent = [];
  const calls = [];
  const telegram = async (method, body) => { sent.push({ method, ...body }); return { message_id: 7 }; };
  const reports = [];
  const handle = createBot({ telegram, userId: owner, now, report: error => reports.push(error.message),
    rbs: async (route, body) => { calls.push([route, body]); return rbs(route, body); } });
  const say = (text, from = owner, type = 'private') =>
    handle({ message: { text, from: { id: from }, chat: { id: from, type } } });
  const tap = data => handle({ callback_query: { id: 'q', data, from: { id: owner },
    message: { message_id: 7, chat: { id: owner, type: 'private' } } } });
  const last = () => sent.at(-1);
  const buttons = () => last().reply_markup.inline_keyboard.flat();
  return { sent, calls, reports, say, tap, last, buttons };
}

test('never replies to strangers, and says why on the console', async () => {
  const bot = setup();
  await bot.say('/now', 222);
  await bot.say('/now', 222, 'group');
  assert.equal(bot.sent.length + bot.calls.length, 0);
  assert.match(bot.reports[0], /222.*TELEGRAM_USER_ID/);
});

test('tells the owner to use a private chat, without touching RBS from a group', async () => {
  const bot = setup();
  await bot.say('hello', owner, 'group');
  await bot.say('/now', owner, 'group');
  assert.equal(bot.calls.length, 0);
  assert.equal(bot.sent.length, 1);
  assert.match(bot.last().text, /private chat/);
});

test('the day overview is sent as a picture', async () => {
  const bot = setup(async () => ({ status: 'complete', room_count: 40, free_rooms: 12,
    image: Buffer.from('png').toString('base64') }));
  await bot.tap('o|2026-12-06');
  assert.deepEqual(bot.calls, [['overview', { date: '2026-12-06', from: '07:00', to: '22:00' }]]);
  const photo = bot.sent.find(entry => entry.method === 'sendPhoto');
  assert.match(photo.caption, /12 of 40/);
  assert.ok(Buffer.isBuffer(photo.photo));
});

test('free now starts at the next half hour, never one already under way', async () => {
  const bot = setup();
  await bot.say('/now');
  assert.deepEqual(bot.calls, [['find', { date: '2026-12-05', from: '14:30', to: '15:30', capacity: 0 }]]);
  assert.match(bot.last().text, /1 room\(s\) free/);
});

test('five taps reach a search, with every button within the Telegram limit', async () => {
  const bot = setup(async route => route === 'find' ? found :
    { room: 'W3-06-07-DR09', slots: [{ from: '15:00', status: 'available' }] });
  await bot.say('/find');
  const seen = [];
  for (const pick of [1, 0, 1, 2, 0]) {
    const choice = bot.buttons()[pick];
    seen.push(choice.callback_data);
    await bot.tap(choice.callback_data);
  }
  assert.deepEqual(bot.calls[0], ['find', { date: '2026-12-06', from: '07:00', to: '08:00', capacity: 6 }]);
  assert.equal(bot.calls[1][0], 'schedule');
  assert.match(bot.last().text, /Not reserved/);
  assert.ok(seen.every(data => Buffer.byteLength(data) <= 64));
});

test('does not offer times already passed today', async () => {
  const bot = setup();
  await bot.tap('f|2026-12-05');
  assert.equal(bot.buttons()[0].text, '14:30');
});

test('says when an answer is incomplete or RBS cannot be reached', async () => {
  const unverified = setup(async () => ({ status: 'unverified', rooms: [] }));
  await unverified.say('/now');
  assert.match(unverified.last().text, /does NOT mean/);
  const down = setup(async () => { throw new RbsError('LOGIN_BLOCKED', 'x'); });
  await down.say('/now');
  assert.match(down.last().text, /blocked/);
});

test('booking capture hides identifying values and keeps the shape', () => {
  const masked = redactBody('__RequestVerificationToken=abc&RSRC_ID=42&SearchDate=5+Dec+2026' +
    '&Purpose=study&Email=a%40b.test&blob=ZXlKaGJHY2lPaUpJVXpJ', 'application/x-www-form-urlencoded');
  assert.deepEqual(masked, { __RequestVerificationToken: '<hidden>', RSRC_ID: '42', SearchDate: '5 Dec 2026',
    Purpose: '<hidden>', Email: '<hidden>', blob: '<text 20>' });
});

test('tapping the same menu twice is not an error', async () => {
  const sent = [];
  const handle = createBot({ userId: owner, rbs: async () => found, telegram: async (method, body) => {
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
  const first = bot.tap('b');
  await new Promise(resolve => setImmediate(resolve));
  await bot.tap('menu');
  release({ bookings: [] });
  await first;
  assert.equal(bot.last().text, 'Discussion rooms');
});

test('a slow server is reported as a timeout, not as unreachable', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new DOMException('slow', 'TimeoutError'); });
  const call = createClient({ url: 'http://127.0.0.1:1', token: 'x' });
  await assert.rejects(call('find'), { code: 'TIMEOUT' });
});

test('the bot drives a real server and browser against the fake SIT', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sit-bot-'));
  const sit = fakeSit();
  const session = createSession({ prepare: sit.prepare, sessionFile: join(directory, 's.json'),
    blockFile: join(directory, 'b.json'),
    credentials: async () => ({ username: 'student@example.test', password: 'test-only-password' }) });
  const token = 'test-token-'.padEnd(40, 'x');
  const server = createHttpServer({ service: createService({ session }), token });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.close(); await session.close(); await rm(directory, { recursive: true, force: true }); });
  const bot = setup(createClient({ url: `http://127.0.0.1:${server.address().port}`, token }));
  const day = today(new Date(Date.now() + 2 * 86_400_000));
  await bot.tap(`f|${day}|1400|60|0`);
  assert.match(bot.last().text, /2 room\(s\) free/);
  assert.equal(sit.state.passwords, 1);
});
