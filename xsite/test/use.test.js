// What a person runs into on a phone: vague words, misnamed files, old buttons, codes typed with a space. All fakes.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createClient } from '../client/index.js';
import { tasks } from '../core/agenda.js';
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

test('a file is opened without asking only when its own name has every word', async () => {
  const folder = join(root, 'UCS1001-Critical-Thinking-BAC-2026-2027-T1_43');
  const lists = async titles => writeFile(join(folder, 'data.json'), JSON.stringify({ id: 43, name: 'UCS', taken: 1,
    sections: { content: { state: 'ok', items: titles.map(([title, section], i) => ({ id: i + 1, title, section, type: 'txt', modified: 'a' })) } } }));
  await mkdir(join(folder, 'files'), { recursive: true });
  for (const name of ['Quiz 1 answers', 'Answers', 'Notes']) await writeFile(join(folder, 'files', `${name}.txt`), `text of ${name}`);
  const saved = names => writeFile(join(folder, 'files', '.saved.json'),
    JSON.stringify(Object.fromEntries(names.map((name, i) => [i + 1, { name: `${name}.txt`, modified: 'a' }]))));
  const ask = () => service.read({ module: '43', file: 'quiz 1 answers please' });

  await lists([['Quiz 1 answers', ''], ['Answers', 'Quiz 1']]);
  await saved(['Quiz 1 answers', 'Answers']);
  assert.match(await ask(), /text of Quiz 1 answers/);

  await rm(join(folder, 'files', 'Quiz 1 answers.txt'));
  await lists([['Answers', 'Quiz 1'], ['Notes', 'Quiz 1 answers']]);
  await saved(['Answers', 'Notes']);
  await assert.rejects(ask(), { code: 'SEVERAL_FILES' });
});

test('words that say nothing find nothing, not everything', async () => {
  assert.equal((await service.find({ query: 'please send me the' })).total, 0);
});

test('the rest of a long file can be asked for', async () => {
  await writeFile(join(root, 'INF1103-Programming-2026-27-T1_42', 'files', 'long.txt'), `${'a'.repeat(150_000)}THE END`);
  assert.doesNotMatch(await service.read({ module: 'inf1103', file: 'long.txt' }), /THE END/);
  assert.match(await service.read({ module: 'inf1103', file: 'long.txt', offset: 149_990 }), /THE END/);
});

test('every kind of old button says so', async () => {
  for (const kind of ['mod', 'cat', 'down', 'get']) {
    await start().tap(`${kind}|gone`);
    assert.match(sent.at(-1).text, /button has expired/, kind);
  }
});

test('only work that is still open is listed, back to a week ago', async () => {
  const now = Date.parse('2026-10-20T00:00:00Z');
  const due = days => new Date(now + days * 86_400_000).toISOString();
  const items = [['Open', 3], ['Handed in', 3, { submitted: due(-1) }], ['Ticked off', 3, { done: true }], ['Just missed', -6],
    ['Long gone', -8], ['No date', null]].map(([title, days, more]) => ({ title, due: days === null ? null : due(days), ...more }));
  await rm(root, { recursive: true });
  await mkdir(join(root, 'Maths_1'), { recursive: true });
  await writeFile(join(root, 'Maths_1', 'data.json'), JSON.stringify({ id: 1, name: 'Maths', taken: now,
    sections: { assignments: { items }, quizzes: { items: [] }, due: { items: [] } } }));
  const text = await tasks(root, now);
  assert.deepEqual(items.map(item => item.title).filter(title => text.includes(title)), ['Open', 'Just missed', 'No date']);
  assert.match(text, /## No date on xSiTe\n\n.*No date/);
});

test('a double tap does the work once', async () => {
  let refreshes = 0;
  const bot = start({ ...service, refresh: async () => {
    refreshes += 1;
    await new Promise(resolve => setTimeout(resolve, 5));
    return { state: 'done', problems: [] };
  } });
  await Promise.all([bot.tap('refresh'), bot.tap('refresh')]);
  assert.equal(refreshes, 1);
  await bot.tap('refresh');
  assert.equal(refreshes, 2);
});

test('part of a word is enough, but a short word or a number must match whole', async () => {
  const titles = async query => (await service.find({ query })).files.map(file => file.title).join();
  assert.match(await titles('tutor sets'), /Tutorial Topic 3 Sets/);
  assert.doesNotMatch(await titles('se'), /Sets/);
});

// Modules of two trimesters, one that runs all year and a toolkit, each with a "Week 5 Lab" in its own folder.
async function years() {
  await rm(root, { recursive: true });
  const names = ['INF1001-Old-Topic-2025-26-T3_1', 'INF1102-Systems-2026-27-T1_2', 'INF1103-Programming-2026-27-T1_3',
    'UDC1001-Digital-AY2026-2027_4', 'Study-Toolkit_5'];
  for (const name of names) {
    const items = [{ id: 1, title: 'Week 5 Lab', section: `Labs of ${name.split('-')[0]} / Part 2`, type: 'txt', modified: 'a' }];
    await mkdir(join(root, name), { recursive: true });
    await writeFile(join(root, name, 'data.json'), JSON.stringify({ name, taken: 1, sections: { content: { state: 'ok', items } } }));
    await saveFiles(join(root, name, 'files'), items, async () => ({ status: 200, bytes: Buffer.from(name) }));
  }
  return createService({ root, xsite: {} });
}
const codes = ({ files }) => files.map(file => file.module.split('-')[0]).sort();
const press = (bot, text) => {
  const found = buttons().find(entry => entry.text.includes(text));
  assert.ok(found, `${text} not in: ${buttons().map(entry => entry.text).join(' | ')}`);
  return bot.tap(found.callback_data);
};

test('each answer says its module and folder, and its number is the number on its button', async () => {
  const bot = start(await years());
  await bot.type('week 5 lab');
  const { text } = sent.at(-1);
  assert.match(text, /📘 INF1102 Systems\n📁 Labs of INF1102 › Part 2\n\d\. Week 5 Lab/);
  for (const entry of buttons().filter(({ text }) => /^\d/.test(text))) {
    const [, number, code] = /^(\d)\. (\w+) · /.exec(entry.text);
    assert.match(text, new RegExp(`📘 ${code}[^📘]*\\n${number}\\. `, 'u'));
    await bot.tap(entry.callback_data);
    const file = sent.at(-1);
    assert.match(file.document.bytes.toString(), new RegExp(`^${code}`));
    assert.match(file.caption, new RegExp(`${code}[^]*Labs of ${code} › Part 2`));
    sent.pop();
    while (!sent.at(-1).reply_markup) sent.pop();
  }
});

test('one match says where it is from too', async () => {
  await start().type('topic 3 tutorial answers');
  assert.match(sent.at(-1).text, /📘 INF1103 Programming/);
});

test('the newest trimester comes first, and the rest is one tap away', async () => {
  const busy = await years();
  const found = await busy.find({ query: 'week 5 lab' });
  assert.deepEqual([codes(found), found.elsewhere], [['INF1102', 'INF1103', 'UDC1001'], 2]);
  const all = await busy.find({ query: 'week 5 lab', all: true });
  assert.deepEqual([all.total, all.elsewhere], [5, 0]);
  assert.ok(all.files.some(file => file.label === 'INF1001 Old Topic (2025/26 T3)'));
  assert.deepEqual(codes(await busy.find({ query: 'old topic lab' })), ['INF1001']); // Only there, so it is shown.
  const bot = start(busy);
  await bot.type('week 5 lab');
  await press(bot, 'Other modules (2)');
  assert.match(sent.at(-1).text, /Study Toolkit/);
});

test('favourites go first until they are removed, and never hide a new trimester', async () => {
  const busy = await years();
  const bot = start(busy);
  const search = async () => codes(await busy.find({ query: 'week 5 lab' }));
  await bot.type('/files');
  await press(bot, 'Choose favourites');
  await press(bot, '🤍 INF1103');
  assert.ok(buttons().some(({ text }) => text.startsWith('❤️ INF1103')));
  assert.deepEqual(await search(), ['INF1103']);
  await press(bot, 'Done');
  assert.deepEqual(buttons().map(({ text }) => text).filter(text => /INF|UDC/.test(text)), ['❤️ INF1103 Programming']);
  await busy.read({ module: 'INF1102', file: 'week 5 lab' }); // Another change to the same file keeps them.
  assert.deepEqual(await search(), ['INF1103']);

  await busy.favourite({ module: 'INF1103', on: false });
  await busy.favourite({ module: 'INF1001' });
  assert.deepEqual(await search(), ['INF1001', 'INF1102', 'INF1103', 'UDC1001']);
  await bot.type('/files');
  await press(bot, 'Choose favourites');
  await press(bot, '❤️ INF1001');
  assert.deepEqual(await search(), ['INF1102', 'INF1103', 'UDC1001']);
});

test('many answers: first the module, then pages that together hold every file once', async () => {
  const busy = await years();
  const folder = join(root, 'INF1102-Systems-2026-27-T1_2', 'files');
  for (let i = 1; i <= 19; i += 1) await writeFile(join(folder, `Lab sheet ${i}.txt`), 'x');
  const bot = start(busy);
  await bot.type('lab');
  assert.match(sent.at(-1).text, /22 files for "lab"\. Which module\?/);
  await press(bot, 'INF1102');
  const seen = [];
  for (;;) {
    seen.push(...buttons().map(({ text }) => text).filter(text => /^\d/.test(text)));
    if (!buttons().some(({ text }) => text === 'More')) break;
    await press(bot, 'More');
  }
  assert.deepEqual(seen.map(text => parseInt(text, 10)), Array.from({ length: 20 }, (_, i) => i + 1));
  assert.equal(new Set(seen.map(text => text.replace(/^\d+/, ''))).size, 20);
  await press(bot, 'Modules');
  assert.match(sent.at(-1).text, /Which module/);
});

test('/clear deletes all that Telegram allows, whatever the length of the chat, and nothing without being asked', async () => {
  for (const [old, recent] of [[0, 1], [0, 250], [3, 1], [70, 130], [500, 99], [1, 100], [0, 1500]]) {
    const total = old + recent;
    const there = new Set(Array.from({ length: total }, (_, i) => i + 1));
    let calls = 0;
    const said = [];
    // As Telegram does: at most 100 at once, unknown ones are skipped, and one that is too old refuses them all.
    const bot = createBot({ xsite: service, userId: 1, telegram: async (method, body) => {
      if (method === 'sendMessage') return said.push(body.text);
      assert.equal(method, 'deleteMessages');
      calls += 1;
      assert.ok(body.message_ids.length >= 1 && body.message_ids.length <= 100 && body.message_ids.every(id => id >= 1));
      if (body.message_ids.some(id => id <= old)) throw new Error("message can't be deleted");
      body.message_ids.forEach(id => there.delete(id));
    } });
    const send = (text, from = 1) => bot.handle({ message: { text, chat, from: { id: from }, message_id: total } });
    await send('hello');
    await send('/clear', 2);
    assert.equal(there.size, total);
    await send('/clear');
    assert.equal(there.size, Math.max(old, total - 1000), `${old} old, ${recent} recent`);
    assert.match(said.at(-1), /^Cleared/);
    assert.ok(calls <= 25, `${calls} calls`);
  }
});

test('when Telegram refuses to clear, it says so', async () => {
  const said = [];
  const bot = createBot({ xsite: service, userId: 1, telegram: async (method, body) => {
    if (method === 'deleteMessages') throw new Error('no');
    said.push(body.text);
  } });
  await bot.handle({ message: { text: '/clear', chat, from: { id: 1 }, message_id: 5 } });
  assert.match(said.join(), /^Telegram did not let me/);
});
