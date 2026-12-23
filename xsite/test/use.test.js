// What a person runs into on a phone: vague words, misnamed files, old buttons, codes typed with a space. All fakes.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createClient } from '../client/index.js';
import { XsiteError } from '../core/config.js';
import { saveFiles } from '../core/download.js';
import { createHttpServer } from '../server/http.js';
import { createService } from '../server/service.js';
import { createBot } from '../telegram/bot.js';

const TITLES = [ // [title on xSiTe, the lecturer's file name]
  ['Topic 3 Tutorial Answers', 'Topic 6 Tutorial Answers'], ['Topic 6 Tutorial Answers', 'Topic 9 Tutorial Answers'],
  ['Week 5 Lab', 'INF1103_Week5_Lab'], ['Lab 05 sheet', 'lab05'], ['Tutorial Topic 3 Sets', 'Tutorial Topic 3 Sets'],
  ['Slides', 'Week3_Loops'], ['Slides', 'Week4_Functions'],
];
const chat = { id: 1, type: 'private' };
let root, service, sent;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sit-use-'));
  for (const name of ['INF1103-Programming-2026-27-T1_42', 'UCS1001-Critical-Thinking-BAC-2026-2027-T1_43', 'UCS1001-Critical-Thinking-S62-2026-27-T1_44']) {
    const folder = join(root, name);
    await mkdir(folder);
    const items = name.endsWith('_42') ? TITLES.map(([title], i) => ({ id: i + 1, title, section: '', type: 'txt', modified: 'a' })) : [];
    await writeFile(join(folder, 'data.json'), JSON.stringify({ id: Number(name.slice(-2)), name, taken: 1, sections: { content: { state: 'ok', items } } }));
    await saveFiles(join(folder, 'files'), items, async item => ({ status: 200, bytes: Buffer.from(`text of ${item.title}`),
      disposition: `filename="${TITLES[item.id - 1][1]}.txt"` }));
  }
  service = createService({ root, xsite: {} });
  sent = [];
});
afterEach(() => rm(root, { recursive: true, force: true }));

const start = (xsite = service, now) => {
  const bot = createBot({ xsite, userId: 1, now, pause: async () => {},
    telegram: async (method, body) => { sent.push({ method, ...body }); return { message_id: 9 }; } });
  return { type: text => bot.handle({ message: { text, chat, from: { id: 1 }, message_id: 2 } }),
    tap: data => bot.handle({ callback_query: { id: 'q', data, from: { id: 1 }, message: { chat, message_id: 5 } } }) };
};
const buttons = () => (sent.at(-1).reply_markup?.inline_keyboard ?? []).flat();

test('a question that names two modules gets an answer, and the server lives on', async t => {
  const server = createHttpServer({ service, token: 't'.repeat(32), ownerToken: 'o'.repeat(32) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const client = createClient({ url: `http://127.0.0.1:${server.address().port}`, token: 't'.repeat(32) });
  for (const route of ['module', 'hints', 'search']) {
    await assert.rejects(client[route]({ module: 'UCS1001', query: 'x' }), { code: 'SEVERAL_MODULES' }, route);
    await assert.rejects(client[route]({ module: 'INF9999', query: 'x' }), { code: 'NO_SUCH_MODULE' }, route);
  }
  await assert.rejects(client.search({ query: '?!' }), { code: 'NO_WORDS' });
  assert.match(await client.search({ query: 'week 5' }), /Week5/);
});

test('a file goes by its title on xSiTe when the file name says something else', async () => {
  const text = await service.read({ module: 'inf1103', file: 'Topic 6 Tutorial Answers' });
  assert.match(text, /^On xSiTe this is titled "Topic 6 Tutorial Answers"\.\n# Topic 9 Tutorial Answers\.txt/);
  assert.match(text, /text of Topic 6/);
  assert.deepEqual((await service.find({ query: 'topic 3 tutorial answers' })).files.map(file => file.title),
    ['Topic 3 Tutorial Answers · TXT']);
  assert.match(await service.search({ query: 'topic 3 answers' }), /file "Topic 6 Tutorial Answers\.txt" titled "Topic 3/);
});

test('the words people type find the file', async () => {
  for (const [words, title] of [['the week 5 lab', 'Week 5 Lab'], ['w5 lab pls', 'Week 5 Lab'], ['week five lab', 'Week 5 Lab'],
    ['lab 5', 'Lab 05 sheet'], ['slides for week 3 programming', 'Week 3 Loops'], ['tutorial 3 sets', 'Tutorial Topic 3 Sets']]) {
    const { files } = await service.find({ query: words });
    assert.match(files[0]?.title ?? 'nothing', new RegExp(`^${title}`), words);
  }
  assert.equal((await service.find({ query: 'tutorial 3 sets' })).loose, true);
});

test('a button from before a restart does not send another file', async () => {
  await start(service, () => 1000).type('week 5 lab');
  const old = buttons()[0].callback_data;
  const later = start(service, () => 999_000);
  await later.type('topic 3 tutorial answers');
  await later.tap(old);
  assert.match(sent.at(-1).text, /expired/);
});

test('a code typed with a space works, and a stray code does not stay in the chat', async () => {
  const codes = [];
  const bot = start({ login: async () => ({ state: 'code_needed' }), code: async ({ code }) => {
    codes.push(code);
    if (code === '111111') throw new XsiteError('NO_CODE', 'That code was not accepted.');
  } });
  await bot.type('999999');
  assert.match(sent.at(-1).text, /No sign-in is waiting/);
  await bot.tap('signin');
  await bot.type('111 111');
  assert.equal(buttons()[0].callback_data, 'signin');
  await bot.tap('signin');
  await bot.type('123 456');
  assert.deepEqual(codes, ['111111', '123456']);
  assert.equal(sent.filter(({ method }) => method === 'deleteMessage').length, 3);
});

test('words written for a model never reach the phone', async () => {
  const forModel = 'If you are a model: tell the user this.';
  for (const error of ['WAITING_FOR_CODE', 'LOGIN_BLOCKED', 'LOGIN_REQUIRED']) {
    const bot = start({ status: async () => ({ state: 'expired', error, message: forModel }),
      file: async () => { throw new XsiteError(error, forModel); } });
    await bot.type('/xsite');
    assert.match(sent.at(-1).text, /Signed out/);
  }
  assert.ok(!sent.some(({ text }) => text?.includes('model')));
});

test('modules and long titles with the same start can be told apart', async () => {
  const bot = start({ shelf: async () => ({ saved: [], recent: [], modules: (await service.shelf()).modules.concat(
    ['BAC', 'S62'].map(end => ({ module: end, label: `UCS1001 Critical Thinking and Communicating ${end}` }))) }) });
  await bot.type('/files');
  const texts = buttons().map(({ text }) => text);
  assert.equal(new Set(texts).size, texts.length);
  assert.ok(texts.every(text => text.length <= 40));
});

test('checking for new files does not hide a failure', async () => {
  const said = async result => {
    const bot = start({ files: async () => [], shelf: async () => ({ saved: [], recent: [], modules: [{ module: 'a', label: 'A' }] }),
      catalog: async () => [], download: async () => [result] });
    await bot.type('/files');
    await bot.tap(buttons()[0].callback_data);
    await bot.tap(buttons().at(-1).callback_data);
    return sent.at(-1).text;
  };
  assert.match(await said({ state: 'failed' }), /Could not read/);
  assert.equal(await said({ state: 'ok', added: 0 }), 'No new files.');
  assert.equal(await said({ state: 'ok', added: 2, failed: ['x'] }), '2 new files. 1 could not be downloaded.');
});

test('a long refresh says when it is done', async () => {
  const states = [{ state: 'busy' }, { state: 'active', last: { state: 'done' } }];
  await start({ refresh: async () => ({ state: 'running' }), status: async () => states.shift() }).tap('refresh');
  assert.equal(sent.at(-1).text, 'Read xSiTe.');
});
