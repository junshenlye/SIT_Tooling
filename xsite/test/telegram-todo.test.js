// /todo on Telegram and who may tick. Modules, names and sentences are made up.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createClient } from '../client/index.js';
import { when } from '../core/text.js';
import { createHttpServer } from '../server/http.js';
import { createService } from '../server/service.js';
import { createBot } from '../telegram/bot.js';

const NOW = Date.parse('2026-10-01T02:00:00Z');
const chat = { id: 1, type: 'private' };
let root, now, service, sent, site;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sit-tgtodo-'));
  now = NOW;
  sent = [];
  service = createService({ root, xsite: {}, now: () => now });
  site = { assignments: [{ title: 'Essay' }, { title: 'Report 2', due: '2026-11-20T15:59:00Z' }],
    quizzes: [{ title: 'Peer quiz', due: '2026-10-05T10:00:00Z' }, { title: 'Practice quiz' }, { title: 'Old quiz', due: '2026-09-28T10:00:00Z' }],
    announcements: [{ title: 'Dates', posted: '2026-09-28T02:00:00Z', body: 'The lab test is on 21 Oct 2026.' }] };
  await write();
});
afterEach(() => rm(root, { recursive: true, force: true }));
async function write() {
  const folder = join(root, 'INF9101-Maths-2026-27-T1_1');
  await mkdir(join(folder, 'files'), { recursive: true });
  await writeFile(join(folder, 'data.json'), JSON.stringify({ id: 1, name: 'INF9101 Maths', taken: NOW, sections: Object.fromEntries(
    Object.entries(site).map(([key, items]) => [key, { state: 'ok', items: items.map((item, i) => ({ id: i + 1, ...item })) }])) }));
  await writeFile(join(folder, 'files', 'brief.txt'), 'Report 1 is due on Wed, 7 Oct 2026, 2359 hours. Write 800 words.');
}
const report = { module: 'INF9101', title: 'Report 1', due: '2026-10-07', time: '23:59', source: 'file "brief.txt"',
  quote: 'Report 1 is due on Wed, 7 Oct 2026, 2359 hours.', needs: [{ what: 'Length', value: '800 words', quote: 'Write 800 words.' }] };
const start = (xsite = service) => {
  const bot = createBot({ xsite, userId: 1, now: () => now, telegram: async (method, body) => { sent.push({ method, ...body }); return { message_id: 9 }; } });
  return { type: (text, from = 1) => bot.handle({ message: { text, chat, from: { id: from }, message_id: 2 } }),
    tap: (data, from = 1) => bot.handle({ callback_query: { id: 'q', data, from: { id: from }, message: { chat, message_id: 5 } } }) };
};
const buttons = () => (sent.at(-1).reply_markup?.inline_keyboard ?? []).flat();
const press = (bot, text) => {
  const found = buttons().find(entry => entry.text.includes(text));
  assert.ok(found, `${text} not in: ${buttons().map(entry => entry.text).join(' | ')}`);
  return bot.tap(found.callback_data);
};

test('/todo shows this week, later, no date and how many dates are not checked', async () => {
  await service.save(report);
  await start().type('/todo');
  assert.equal(sent.at(-1).text, `To do. xSiTe was last read Thu, 1 Oct 2026, 10:00.
Email and lectures are not included.

Past due
1. ${when('2026-09-28T10:00:00Z').replace(' 2026', '')}: Old quiz (INF9101)

This week
2. Mon, 5 Oct, 18:00: Peer quiz (INF9101)
3. Wed, 7 Oct, 23:59: Report 1 (INF9101)
    Length: 800 words

Later
4. Fri, 20 Nov, 23:59: Report 2 (INF9101)

No date
5. Essay (INF9101)
Not shown: 1 for practice.

1 date found in announcements and files is not checked. Ask Claude about it.`);
  assert.equal(sent.at(-1).parse_mode, undefined);
});

test('a tick takes the item off, can be taken back, and the brief is one tap away', async () => {
  await service.save(report);
  const bot = start();
  await bot.type('/todo');
  await press(bot, '✓ 3');
  assert.equal(sent.at(-1).method, 'editMessageText');
  assert.doesNotMatch(sent.at(-1).text, /Report 1/);
  await press(bot, '✓ 2'); // One that xSiTe lists.
  assert.doesNotMatch(sent.at(-1).text, /Peer quiz/);
  await press(bot, 'Ticked off (2)');
  await press(bot, 'Report 1');
  await press(bot, 'Back');
  assert.match(sent.at(-1).text, /Report 1/);
  await press(bot, '📄 2');
  assert.equal(sent.at(-1).document.name, 'brief.txt');
});

test('only the owner ticks: not a stranger, and not the token that a model has', async t => {
  await service.save(report);
  const bot = start();
  await bot.type('/todo');
  const { callback_data } = buttons().find(({ text }) => text === '✓ 3');
  await bot.tap(callback_data, 2);
  const server = createHttpServer({ service, token: 't'.repeat(32), ownerToken: 'o'.repeat(32) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const model = createClient({ url, token: 't'.repeat(32) });
  await assert.rejects(model.tick({ key: 't1', on: true }), { code: 'OWNER_ONLY' });
  await assert.rejects(model.save({ ...report, id: 't1', done: true }), { code: 'INVALID_REQUEST' });
  assert.match(await model.tasks(), /Report 1/);
  const owner = createClient({ url, token: 't'.repeat(32), ownerToken: 'o'.repeat(32) });
  await assert.rejects(owner.tick({ key: 'nothing', on: true }), { code: 'NO_SUCH_ITEM' });
  await assert.rejects(owner.tick({ key: 't1', on: 'yes' }), { code: 'INVALID_REQUEST' });
  await owner.tick({ key: 't1', on: true });
  assert.doesNotMatch(await model.tasks(), /Report 1/);
});

test('text from a course is shortened, on one line, and stays one message however much there is', async () => {
  site.quizzes = Array.from({ length: 90 }, (_, i) => ({ title: `Quiz ${i} <b>*bold*</b>\n/clear ${'long '.repeat(60)}`, due: '2026-10-05T10:00:00Z' }));
  site.announcements = [{ title: 'Many', posted: '2026-09-28T02:00:00Z', body: Array.from({ length: 6 }, (_, i) => `The test on ${i + 2} Oct 2026 ${'long '.repeat(40)}.`).join('\n') }];
  await write();
  await start().type('/todo');
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.length < 3800 && buttons().length <= 100);
  assert.match(sent[0].text, /and \d+ more/);
  assert.match(sent[0].text, /\n1\. Mon, 5 Oct, 18:00: Quiz 0 <b>\*bold\*<\/b> \/clear long/);
});

test('shortening never cuts an emoji in half, which Telegram would refuse', async () => {
  site.quizzes = Array.from({ length: 6 }, (_, i) => ({ title: `${'x'.repeat(i)}${'😀'.repeat(60)}`, due: '2026-10-05T10:00:00Z' }));
  await write();
  await start().type('/todo');
  assert.ok(sent[0].text.isWellFormed());
});

test('an old reading, an unreadable list and an empty one say so', async () => {
  now += 3 * 86_400_000;
  await start().type('/todo');
  assert.match(sent.at(-1).text, /last read Thu, 1 Oct 2026, 10:00\. That is 3 days ago: send \/xsite\./);
  now = NOW;
  await writeFile(join(root, '.todo.json'), '{"half');
  await start().type('/todo');
  assert.match(sent.at(-1).text, /What Claude saved cannot be read/);
  await rm(join(root, '.todo.json'));
  site = { assignments: [], quizzes: [], announcements: [] };
  await write();
  await rm(join(root, 'INF9101-Maths-2026-27-T1_1', 'files', 'brief.txt'));
  await start().type('/todo');
  assert.match(sent.at(-1).text, /Nothing to do that I know of\./);
});

test('an old tick button says so', async () => {
  await start().tap('tick|gone');
  assert.match(sent.at(-1).text, /button has expired/);
});

test('a button on an old message never ticks what the item was changed into', async () => {
  await service.save(report);
  const bot = start();
  await bot.type('/todo');
  const old = buttons().find(({ text }) => text === '✓ 3').callback_data;
  site.announcements.push({ title: 'New', posted: '2026-09-29T02:00:00Z', body: 'Report 2 is due on 14 Oct 2026.' });
  await write();
  await service.save({ module: 'INF9101', id: 't1', title: 'Report 2', due: '2026-10-14', source: 'New', quote: 'Report 2 is due on 14 Oct 2026.', separate: true });
  await bot.tap(old);
  assert.match(sent.at(-1).text, /changed.*\/todo/);
  assert.match(await service.tasks(), /Report 2 \(.*saved as t1/);
});

test('a date that only a text gives is shown when it is near, as not checked', async () => {
  site.announcements.push({ title: 'Room', posted: '2026-09-29T02:00:00Z', body: `The juggling test is on 6 Oct 2026, 6 pm. ${'word '.repeat(40)}` });
  await write();
  await start().type('/todo');
  assert.match(sent.at(-1).text, /\n\nThis week, found in texts, not checked\n• Tue, 6 Oct: Room: "The juggling test is on 6 Oct 2026, 6 pm\." \(INF9101\)\n/);
  assert.match(sent.at(-1).text, /1 more date in announcements/);
});

test('a button stays within the 64 bytes that Telegram allows, and after a restart ticks nothing', async () => {
  await service.save({ ...report, title: `Report 1 ${'é'.repeat(100)}` });
  await start().type('/todo');
  assert.ok(buttons().every(({ callback_data }) => Buffer.byteLength(callback_data) <= 64));
  const old = buttons().find(({ text }) => text === '✓ 3').callback_data;
  now += 1000;
  const bot = start();
  await bot.type('/todo');
  await bot.tap(old);
  assert.match(sent.at(-1).text, /button has expired/);
  assert.deepEqual((await service.todo()).ticked, []);
});

test('what xSiTe leaves open for years is only counted, but something saved is always listed', async () => {
  site.quizzes.push({ title: 'Mock test', due: '2028-12-31T15:59:00Z' });
  site.announcements.push({ title: 'Trip', posted: '2026-09-28T02:00:00Z', body: 'The trip report is due on 1 Jun 2027.' });
  await write();
  await service.save({ module: 'INF9101', title: 'Trip report', due: '2027-06-01', source: 'announcement "Trip"', quote: 'The trip report is due on 1 Jun 2027.' });
  await start().type('/todo');
  assert.doesNotMatch(sent.at(-1).text, /Mock test/);
  assert.match(sent.at(-1).text, /Trip report/);
  assert.match(sent.at(-1).text, /Not shown:.*1 due in more than five months/);
});
