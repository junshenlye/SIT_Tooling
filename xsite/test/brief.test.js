// The morning message: one at most, only when there is something to say, and never an old list shown as new. All made up.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { OWNER_ROUTES } from '../server/http.js';
import { createService } from '../server/service.js';
import { createBot } from '../telegram/bot.js';

const DAY = 86_400_000;
let root, now, site, sent, outcome, notice, told, service, bot, broken;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sit-brief-'));
  now = Date.parse('2026-10-01T00:00:00Z'); // A Thursday, 08:00 in Singapore.
  site = { assignments: [], quizzes: [], announcements: [{ id: 1, title: 'Welcome', body: 'hello' }], content: [file(1, 'Week 1 Lab')] };
  sent = [];
  told = [];
  outcome = { state: 'done', problems: [], fresh: [] };
  notice = null;
  broken = false;
  boot();
});
afterEach(() => rm(root, { recursive: true, force: true }));
const file = (id, title, more) => ({ id, title, section: '', type: 'pdf', modified: 'a', ...more });
// As after a restart of the server and the bot.
function boot() {
  service = createService({ root, xsite: {}, now: () => now });
  bot = createBot({ userId: 1, now: () => now, pause: async () => {},
    telegram: async (method, body) => { if (broken) throw new Error('offline'); sent.push({ method, ...body }); },
    xsite: { ...service, refresh: async () => {
      if (outcome.state === 'done') await write();
      return outcome;
    }, health: async ({ told: problems } = {}) => { told.push(...problems ?? []); return 'Working.'; },
    notice: async ({ seen }) => { if (notice?.id === seen) notice = null; return notice; } } });
}
async function write() {
  const folder = join(root, 'INF9101-Maths-2026-27-T1_1');
  await mkdir(join(folder, 'files'), { recursive: true });
  await writeFile(join(folder, 'data.json'), JSON.stringify({ id: 1, name: 'INF9101 Maths', taken: now, sections: Object.fromEntries(
    Object.entries(site).map(([key, items]) => [key, { state: 'ok', items }])) }));
}
// What the owner gets on one morning.
async function morning(days = 1) {
  now += days * DAY;
  sent = [];
  await bot.daily(1);
  assert.ok(sent.length <= 1, `${sent.length} messages`);
  return sent[0]?.text ?? null;
}

test('the first morning does not call everything new, and a quiet one says nothing', async () => {
  assert.equal(await morning(), null);
  assert.equal(await morning(), null);
});

test('one message: what is due in seven days, what is new, and counts that changed', async () => {
  await morning();
  site.quizzes = [{ id: 1, title: 'Quiz 1', due: '2026-10-07T10:00:00Z' }, { id: 2, title: 'Far quiz', due: '2026-12-01T10:00:00Z' }, { id: 3, title: 'Peer review' }];
  site.announcements.push({ id: 2, title: 'Room\n# change', body: 'The lab test is on 20 Oct 2026.', posted: '2026-10-02T00:00:00Z' });
  site.content.push(file(2, 'Week 2 Lab'), file(3, 'Video', { type: 'mp4' }));
  assert.equal(await morning(), `Good morning. xSiTe was read Sat, 3 Oct 2026, 08:00.
Email and lectures are not included.

Due this week
• Wed, 7 Oct, 18:00: Quiz 1 (INF9101)

New announcements
• INF9101: Room # change

New files
• INF9101: Week 2 Lab

Without a date on xSiTe: 1. Dates in texts, not checked: 1.`);
  assert.equal(sent[0].reply_markup.inline_keyboard[0][0].callback_data, 'todo');
  assert.equal(await morning(), null); // Nothing new, and nothing near.
});

test('it is sent once a day, also after a restart', async () => {
  site.quizzes = [{ id: 1, title: 'Quiz 1', due: '2026-10-04T10:00:00Z' }];
  assert.match(await morning(), /Quiz 1/);
  assert.equal(await morning(0), null);
  boot();
  assert.equal(await morning(0), null);
  assert.match(await morning(), /Quiz 1/);
});

test('what was not delivered comes again', async () => {
  await morning();
  site.announcements.push({ id: 2, title: 'Room change', body: 'x' });
  broken = true;
  await bot.daily(1).catch(() => {});
  broken = false;
  assert.match(await morning(), /Room change/);
  assert.equal(await morning(), null);
});

test('an announcement or a file that was changed is named again', async () => {
  await morning();
  site.announcements[0].body = 'hello, the room is E3';
  site.content[0].modified = 'b';
  const text = await morning();
  assert.match(text, /INF9101: Welcome \(changed\)/);
  assert.match(text, /INF9101: Week 1 Lab \(changed\)/);
  assert.equal(await morning(), null);
});

test('a list that is empty for a while does not make old things new', async () => {
  await morning();
  const before = site.announcements;
  site.announcements = [];
  await morning();
  site.announcements = before;
  assert.equal(await morning(), null);
});

test('when the reading failed, it says how old the list is', async () => {
  site.quizzes = [{ id: 1, title: 'Quiz 1', due: '2026-10-07T10:00:00Z' }];
  await morning();
  outcome = { state: 'failed', error: 'FAILED', message: 'Could not reach xSiTe.' };
  const text = await morning(2);
  assert.match(text, /^Refresh failed: Could not reach xSiTe\.\n\nNot up to date: this is from Fri, 2 Oct 2026, 08:00, 2 days ago\.\nEmail/);
  assert.match(text, /1 due this week: \/todo$/);
  assert.doesNotMatch(text, /Good morning/);
});

test('a login prompt, the list and the automatic sign-in message are one message', async () => {
  site.quizzes = [{ id: 1, title: 'Quiz 1', due: '2026-10-07T10:00:00Z' }];
  await morning();
  outcome = { state: 'failed', error: 'WAITING_FOR_CODE', message: 'x' };
  notice = { id: 'n1', text: 'xSiTe signed out and SIT wants your Authenticator code.', signIn: true };
  const text = await morning();
  assert.match(text, /^xSiTe signed out and SIT wants your Authenticator code\.\n\nNot up to date/);
  assert.equal(sent[0].reply_markup.inline_keyboard[0][0].callback_data, 'signin');
  await bot.notices(1);
  assert.equal(sent.length, 1);
  assert.equal(notice, null);
});

test('during the reading the automatic sign-in message waits for the morning message', async () => {
  notice = { id: 'n1', text: 'Code please.', signIn: true };
  let finish;
  const waiting = new Promise(resolve => { finish = resolve; });
  bot = createBot({ userId: 1, now: () => now, telegram: async (method, body) => { sent.push(body); }, xsite: { refresh: () => waiting,
    notice: async ({ seen }) => { if (notice?.id === seen) notice = null; return notice; } } });
  const daily = bot.daily(1);
  await bot.notices(1);
  assert.equal(sent.length, 0);
  finish({ state: 'failed', error: 'WAITING_FOR_CODE' });
  await daily;
  assert.deepEqual(sent.map(({ text }) => text), ['Code please.']);
});

test('a new problem and the Monday sign of life go in the same message', async () => {
  site.quizzes = [{ id: 1, title: 'Quiz 1', due: '2026-10-07T10:00:00Z' }];
  outcome = { state: 'done', problems: ['Maths: x'], fresh: ['Maths: x'] };
  assert.match(await morning(), /^xSiTe was read, but this stopped working:\n• Maths: x\n\nGood morning/);
  assert.deepEqual(told, ['Maths: x']);
  outcome = { state: 'done', problems: [], fresh: [] };
  assert.match(await morning(3), /^Weekly check\. Working\.\n\nGood morning[\s\S]*Quiz 1/);
});

test('what was ticked off is not in it', async () => {
  site.quizzes = [{ id: 1, title: 'Quiz 1', due: '2026-10-07T10:00:00Z' }];
  await write();
  const { week } = await service.todo();
  await service.tick({ key: week[0].key, on: true });
  assert.equal(await morning(), null);
});

test('it stays one message however much is new, and the model cannot use it up', async () => {
  await morning();
  site.quizzes = Array.from({ length: 50 }, (_, i) => ({ id: i, title: `Quiz ${i} ${'long '.repeat(40)}`, due: '2026-10-07T10:00:00Z' }));
  site.announcements = Array.from({ length: 50 }, (_, i) => ({ id: 50 + i, title: 'news '.repeat(60), body: '' }));
  site.content = Array.from({ length: 50 }, (_, i) => file(50 + i, 'file '.repeat(60)));
  const text = await morning();
  assert.ok(text.length < 3800);
  assert.match(text, /… and 42 more/);
  assert.ok(OWNER_ROUTES.has('brief') && OWNER_ROUTES.has('tick'));
});

test('without the list the alerts still come', async () => {
  outcome = { state: 'done', problems: [], fresh: ['Maths: x'] };
  await write();
  await rm(root, { recursive: true });
  bot = createBot({ userId: 1, now: () => now, telegram: async (method, body) => { sent.push(body); }, xsite: { refresh: async () => outcome,
    health: async () => 'Working.', brief: async () => { throw new Error('down'); } } });
  assert.match(await morning(), /stopped working/);
});

test('a deadline is named when it is new or changed and in its last days, and only counted between', async () => {
  site.quizzes = [{ id: 1, title: 'Quiz 1', due: '2026-10-09T10:00:00Z' }];
  assert.match(await morning(), /Due this week\n• Fri, 9 Oct, 18:00: Quiz 1/); // Friday 2 October.
  assert.equal(await morning(), null);
  site.quizzes.push({ id: 2, title: 'Quiz 2', due: '2026-10-10T10:00:00Z' });
  const sunday = await morning();
  assert.match(sunday, /Quiz 2[^]*\n\n1 more due this week: \/todo/);
  assert.doesNotMatch(sunday, /Quiz 1/);
  const monday = await morning();
  assert.match(monday, /\n\n2 due this week: \/todo$/);
  assert.doesNotMatch(monday, /Quiz/);
  site.quizzes[1].due = '2026-10-11T10:00:00Z';
  assert.match(await morning(), /11 Oct, 18:00: Quiz 2/);
  for (let day = 7; day < 10; day += 1) assert.match(await morning(), /9 Oct, 18:00: Quiz 1/);
});

test('what passed while nothing could be sent is still named, once', async () => {
  site.quizzes = [{ id: 1, title: 'Quiz 1', due: '2026-10-09T10:00:00Z' }];
  await morning();
  assert.match(await morning(8), /Was due since the last message\n• Fri, 9 Oct, 18:00: Quiz 1/);
  assert.equal(await morning(), null);
});

test('a long period is not named every morning', async () => {
  site.announcements.push({ id: 2, title: 'Forms', posted: '2026-10-01T00:00:00Z', body: 'No quiz forms from 3 Oct 2026 till 30 Nov 2026.' });
  assert.match(await morning(), /3 Oct to Mon, 30 Nov/);
  await morning();
  assert.equal(await morning(), null);
});

test('when the reading breaks off, the list of the last one is still sent', async () => {
  site.quizzes = [{ id: 1, title: 'Quiz 1', due: '2026-10-03T10:00:00Z' }];
  await write();
  bot = createBot({ userId: 1, now: () => now, telegram: async (method, body) => { sent.push(body); },
    xsite: { ...service, refresh: async () => { throw new Error('gone'); }, notice: async () => null } });
  assert.match(await morning(), /^Refresh failed: gone\n\nNot up to date[^]*Quiz 1/);
});

test('rule: whatever fails on up to two mornings in a row, every deadline is named in its last three days', async () => {
  let state = 11;
  const next = below => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor(state / 2 ** 32 * below); };
  const first = now;
  site.quizzes = Array.from({ length: 25 }, (_, i) => ({ id: i, title: `Quiz <${i}>`, due: new Date(first + (4 + next(40)) * DAY + next(24) * 3_600_000).toISOString() }));
  await write();
  const named = new Map();
  let lost = 0;
  for (let day = 1; day < 48; day += 1) {
    lost = lost < 2 && next(2) ? lost + 1 : 0;
    broken = lost > 0 && next(2) === 0;
    outcome = lost && !broken ? { state: 'failed', error: 'FAILED', message: 'x' } : { state: 'done', problems: [], fresh: [] };
    const down = broken;
    if (next(4) === 0) boot();
    now += DAY;
    sent = [];
    await bot.daily(1).catch(() => {});
    if (down) assert.equal(sent.length, 0);
    for (const [, id] of (sent[0]?.text ?? '').matchAll(/: Quiz <(\d+)>/g)) named.set(Number(id), [...named.get(Number(id)) ?? [], now]);
  }
  for (const { id, due } of site.quizzes) assert.ok(named.get(id)?.some(at => at < Date.parse(due) && Date.parse(due) - at < 3 * DAY), `quiz ${id}`);
});

test('a count that only went down is no reason for a message', async () => {
  site.announcements.push({ id: 2, title: 'Dates', posted: '2026-10-01T00:00:00Z', body: 'Quiz 1 is on 20 Oct 2026. Quiz 2 is on 21 Nov 2026.' });
  assert.match(await morning(), /Dates in texts, not checked: 2/);
  now = Date.parse('2026-10-21T00:00:00Z');
  assert.equal(await morning(0), null);
});

test('a test that only a text mentions is in the message when it is near', async () => {
  site.announcements.push({ id: 2, title: 'Dates', posted: '2026-10-01T00:00:00Z', body: 'The juggling test is on 8 Oct 2026, 6 pm.' });
  assert.match(await morning(), /Found in texts, not checked\n• Thu, 8 Oct: Dates: "The juggling test is on 8 Oct 2026, 6 pm\." \(INF9101\)/);
});

test('a bot that was restarted during the reading still sends the list of that day, once', async () => {
  site.quizzes = [{ id: 1, title: 'Quiz 1', due: '2026-10-02T10:00:00Z' }];
  await write();
  boot();
  await bot.missed(1);
  assert.match(sent[0].text, /Quiz 1/);
  boot();
  await bot.missed(1);
  assert.equal(sent.length, 1);
});
