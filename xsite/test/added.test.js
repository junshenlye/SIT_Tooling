// Transcripts that the owner sends on Telegram: where they go, what is refused, and undo. All fakes, all made up.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createClient } from '../client/index.js';
import { MAX_ADDED, sortOut } from '../core/added.js';
import { saveFiles } from '../core/download.js';
import { evict } from '../core/retention.js';
import { createMcpServer } from '../mcp/tools.js';
import { createHttpServer, OWNER_ROUTES } from '../server/http.js';
import { createService } from '../server/service.js';
import { createBot } from '../telegram/bot.js';
import { fileFrom } from '../telegram/upload.js';

const DAY = 86_400_000;
const NAMES = ['INF1001-Old-Topic-2025-26-T3_1', 'INF1102-Systems-2026-27-T1_2', 'INF1103-Programming-2026-27-T1_3',
  'UCS1001-Writing-BAC-2026-2027-T1_4', 'UCS1001-Writing-S62-2026-27-T1_5'];
const TALK = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\nZed Quill: Zebras are not tested.\n';
const OTHER_TALK = TALK.replace('Zebras', 'Yaks');
const FILE = 'Week 5 Lecture transcript.vtt';
const base64 = text => Buffer.from(text).toString('base64');
let root, service, files;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sit-added-'));
  for (const name of NAMES) {
    await mkdir(join(root, name), { recursive: true });
    await writeFile(join(root, name, 'data.json'), JSON.stringify({ name, taken: 1, sections: { content: { state: 'ok', items: [] } } }));
  }
  files = join(root, NAMES[2], 'files');
  service = createService({ root, transcripts: true, xsite: {} });
});
afterEach(() => rm(root, { recursive: true, force: true }));
const add = (caption, more) => service.addfile({ name: 'recording.vtt', caption, data: base64(TALK), ...more });
const visible = async folder => (await readdir(folder).catch(() => [])).filter(name => !name.startsWith('.')).sort();

test('the caption says the module and the name', () => {
  const modules = NAMES.map(module => ({ module, label: module.replace(/_\d+$/, '').replaceAll('-', ' ').replace(/ \d{4}( \d{2,4})?( T\d)?$/, ''), current: !module.includes('2025') }));
  for (const [caption, code, title] of [
    ['1103 week 5 lecture', 'INF1103', 'Week 5 Lecture'], ['INF1103 wk5 lec', 'INF1103', 'Week 5 Lecture'],
    ['inf 1102 week 05 lab recording', 'INF1102', 'Week 5 Lab Recording'], ['Programming week 2 trees & graphs', 'INF1103', 'Week 2 Trees Graphs'],
    ['1001 old topic week 1', 'INF1001', 'Week 1'], ['1103 week 3 constructor', 'INF1103', 'Week 3 Constructor'], ['ucs1001 s62 week 3 transcript', 'UCS1001', 'Week 3'],
    ['ucs1001 week 3', null], ['week 5 lecture', null], ['9999 programming week 5', null], ['inf week 5', null], ['', null], ['../../etc', null],
  ]) {
    const found = sortOut(caption, modules);
    assert.equal(found.module?.split('-')[0] ?? null, code, caption);
    if (code) assert.equal(found.title, title, caption);
  }
  assert.deepEqual(sortOut('ucs1001 week 3', modules).likely.map(entry => entry.module), NAMES.slice(3));
});

test('a transcript is saved in its module, listed, searched and read', async () => {
  assert.deepEqual(await add('1103 week 5 lecture'), { state: 'added', module: NAMES[2], label: 'INF1103 Programming', file: FILE });
  assert.equal(await readFile(join(files, FILE), 'utf8'), TALK);
  assert.equal((await service.find({ query: '1103 week 5 lecture' })).files[0].file, FILE);
  assert.match(await service.search({ query: 'zebras' }), /INF1103 \| file "Week 5 Lecture transcript\.vtt" \| minute 0/);
  assert.match(await service.read({ module: '1103', file: 'week 5 lecture' }), /\nZebras are not tested\.\n\n\[A transcript can/);
  assert.ok((await service.shelf()).modules.some(entry => entry.module === NAMES[2]));
});

test('the same content is not saved twice, and other content never replaces a file', async () => {
  await add('1103 week 5 lecture');
  assert.deepEqual(await add('1103 week 5 lecture again'), { state: 'same', module: NAMES[2], label: 'INF1103 Programming', file: FILE });
  assert.equal((await add('1103 week 5 lecture', { data: base64(OTHER_TALK) })).file, 'Week 5 Lecture transcript (2).vtt');
  assert.equal(await readFile(join(files, FILE), 'utf8'), TALK);
  assert.equal((await visible(files)).length, 2);
  // Two at the same moment.
  const both = await Promise.all(['a', 'b'].map(word => add('1102 week 1', { data: base64(TALK.replace('Zebras', word)) })));
  assert.equal(new Set(both.map(({ file }) => file)).size, 2);
  assert.equal((await visible(join(root, NAMES[1], 'files'))).length, 2);
});

test('without a clear module it asks, newest trimester first, and saves nothing', async () => {
  for (const caption of ['', undefined, 'week 5 lecture', '9999 week 5']) {
    const { state, modules } = await add(caption);
    assert.equal(state, 'ask');
    assert.deepEqual(modules.map(entry => entry.module), [...NAMES.slice(1), NAMES[0]]);
    assert.equal(modules.at(-1).label, 'INF1001 Old Topic (2025/26 T3)');
  }
  // Without a caption the file's own name is used, but the module is still asked.
  assert.equal((await add('', { name: '1103 week 7.vtt' })).state, 'ask');
  assert.equal((await add('', { name: '1103 week 7.vtt', module: NAMES[2] })).file, 'Week 7 transcript.vtt');
  assert.equal((await add('ucs1001 week 3')).modules.length, 2);
  assert.deepEqual(await visible(join(root, NAMES[1], 'files')), []);
});

test('wrong files are refused with a reason', async () => {
  const refused = async (more, code) => assert.rejects(add('1103 week 5', more), { code }, JSON.stringify(more).slice(0, 80));
  for (const name of ['a.pdf', 'a.vtt.exe', 'vtt', '', undefined, 'a.html']) await refused({ name }, 'WRONG_FILE');
  for (const data of [Buffer.from([0x50, 0x4b, 3, 4, 0, 0]).toString('base64'), Buffer.from([0xff, 0xfe, 0x41, 0]).toString('base64'),
    base64(`${TALK}\0`), Buffer.from(TALK.replace('Zebras', 'Caf\u00e9s'), 'latin1').toString('base64'), '', undefined, 5]) await refused({ data }, 'WRONG_FILE');
  await refused({ data: base64('no captions here') }, 'UNREADABLE_FILE');
  await refused({ data: base64('  \n'), name: 'a.txt' }, 'UNREADABLE_FILE');
  await refused({ data: base64(TALK + 'x'.repeat(MAX_ADDED)) }, 'TOO_LARGE');
  for (const module of ['INF9999', '..', '../x', '1103', '__proto__']) await refused({ module }, 'NO_SUCH_MODULE');
  assert.deepEqual(await visible(files), []);
});

test('whatever the caption, the name is safe and stays in the module', async () => {
  for (const caption of ['../../../etc/passwd', '/a/b\\c:d', '.hidden', '\0\n\r', 'x'.repeat(1000), '龙'.repeat(400), '.saved.json', '-- $(rm) `x` ; |', 'transcript']) {
    const { file } = await add(caption, { module: NAMES[2], data: base64(TALK.replace('Zebras', `z${caption.length}`)) });
    assert.match(file, /^[\p{L}\d][^/\\:\x00-\x1f]*transcript( \(\d+\))?\.vtt$/u, caption);
    assert.ok(Buffer.byteLength(file) < 255);
    assert.ok((await visible(files)).includes(file));
  }
  assert.deepEqual((await readdir(root)).sort(), [...NAMES].sort());
});

test('undo removes a file that was added this way, its text too, and nothing else', async () => {
  await saveFiles(files, [{ id: 1, title: 'Notes', type: 'txt', modified: 'a' }], async () => ({ status: 200, bytes: Buffer.from('notes') }));
  await writeFile(join(files, 'mine.txt'), 'mine');
  await add('1103 week 5 lecture');
  await service.search({ query: 'zebras' });
  assert.ok((await readdir(join(files, '.text'))).includes(`${FILE}.json`));
  for (const file of ['Notes.txt', 'mine.txt', '../data.json', '.saved.json', '.added.json', 'week 5', '__proto__', undefined]) {
    await assert.rejects(service.dropfile({ module: NAMES[2], file }), { code: 'NOT_ADDED' }, String(file));
  }
  await assert.rejects(service.dropfile({ module: '1103', file: FILE }), { code: 'NO_SUCH_MODULE' });
  assert.deepEqual(await service.dropfile({ module: NAMES[2], file: FILE }), { state: 'removed', file: FILE });
  assert.ok(!(await readdir(join(files, '.text'))).includes(`${FILE}.json`));
  assert.deepEqual(await visible(files), ['Notes.txt', 'mine.txt']);
  await assert.rejects(service.dropfile({ module: NAMES[2], file: FILE }), { code: 'NOT_ADDED' });
  assert.match(await service.search({ query: 'zebras' }), /\nNothing found/);
  // Changed since, or also on xSiTe now: it is no longer only what was sent.
  await add('1103 week 5 lecture');
  await writeFile(join(files, FILE), 'edited');
  await assert.rejects(service.dropfile({ module: NAMES[2], file: FILE }), { code: 'NOT_ADDED' });
});

test('an added file survives cleanup and refreshes, also when xSiTe has the same one', async () => {
  await add('1103 week 5 lecture');
  const then = new Date(Date.now() - 99 * DAY);
  await utimes(join(files, FILE), then, then);
  const folder = join(root, NAMES[2]);
  const refreshing = createService({ root, transcripts: true, days: 3, xsite: { snapshot: async () => ({ modules: 5 }), allForums: async () => ({ failed: [] }),
    download: async () => [{ folder, state: 'ok' }], modules: async () => NAMES.map((name, i) => ({ id: i + 1, name, open: true })) } });
  assert.equal((await refreshing.refresh()).state, 'done');
  assert.deepEqual(await visible(files), [FILE]);
  assert.match(await refreshing.search({ query: 'zebras' }), /Week 5/);

  await saveFiles(files, [{ id: 9, title: 'x', type: 'vtt', modified: 'a' }], async () => ({ status: 200, bytes: Buffer.from(TALK), disposition: `filename="${FILE}"` }));
  await utimes(join(files, FILE), then, then);
  assert.equal(await evict(folder, 3), 0);
  await assert.rejects(service.dropfile({ module: NAMES[2], file: FILE }), { code: 'NOT_ADDED' });
  // If it is not known which files were added, nothing is cleared.
  await writeFile(join(files, '.added.json'), '{ broken');
  await assert.rejects(evict(folder, 3), { code: 'BAD_LIST' });
});

async function serve(t, used = service) {
  const server = createHttpServer({ service: used, token: 't'.repeat(32), ownerToken: 'o'.repeat(32) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}`;
  return { model: createClient({ url, token: 't'.repeat(32) }), owner: createClient({ url, token: 't'.repeat(32), ownerToken: 'o'.repeat(32) }) };
}

test('only the owner can add or remove, and only this route takes a large body', async t => {
  const { model, owner } = await serve(t);
  const big = { name: 'a.vtt', caption: '1103 week 5 lecture', data: base64(TALK + `\n\n${'more words '.repeat(100_000)}`) };
  await assert.rejects(model.addfile(big), { code: 'OWNER_ONLY' });
  await assert.rejects(model.dropfile({ module: NAMES[2], file: FILE }), { code: 'OWNER_ONLY' });
  assert.deepEqual(await visible(files), []);
  assert.equal((await owner.addfile(big)).state, 'added');
  await assert.rejects(owner.search({ query: 'x'.repeat(40_000) }), { code: 'INVALID_REQUEST' });
  await assert.rejects(owner.addfile({ ...big, data: 'x'.repeat(MAX_ADDED * 2) }), { code: 'INVALID_REQUEST' });
  assert.equal((await owner.dropfile({ module: NAMES[2], file: FILE })).state, 'removed');
});

test('the file itself, with the names in it, is for the owner only', async t => {
  const { model, owner } = await serve(t);
  await add('1103 week 5 lecture');
  await assert.rejects(model.file({ module: NAMES[2], file: FILE }), { code: 'OWNER_ONLY' });
  assert.equal(Buffer.from((await owner.file({ module: NAMES[2], file: FILE })).data, 'base64').toString(), TALK);
  assert.doesNotMatch(await model.read({ module: NAMES[2], file: FILE }), /Quill/);
});

test('the bot delivers every kind of file with its own token, also one that was cleared', async t => {
  const kinds = ['pdf', 'docx', 'pptx', 'xlsx', 'zip', 'py', 'ipynb', 'html', 'txt', 'vtt', 'srt', 'png'];
  const items = kinds.map((type, id) => ({ id, title: `Handout ${type}`, type, modified: 'a', section: 'Week 1' }));
  const get = async ({ type }) => ({ status: 200, bytes: Buffer.from([0, 255, ...Buffer.from(type)]) });
  await saveFiles(files, items, get);
  await writeFile(join(root, NAMES[2], 'data.json'), JSON.stringify({ id: 3, name: 'x', taken: 1, sections: { content: { state: 'ok', items } } }));
  await add('1103 week 5 lecture');
  const saved = JSON.parse(await readFile(join(files, '.saved.json'), 'utf8'));
  saved[0].evicted = true;
  await writeFile(join(files, '.saved.json'), JSON.stringify(saved));
  await rm(join(files, saved[0].name));
  const { owner } = await serve(t, createService({ root, transcripts: true, xsite: { download: async ({ ids }) => [await saveFiles(files, items, get, undefined, ids)] } }));
  const bot = start({ xsite: owner });
  for (const type of [...kinds, 'added']) {
    await bot.say(type === 'added' ? '1103 week 5 lecture transcript' : `1103 handout ${type}`);
    await bot.press(type === 'added' ? 'Week 5' : `Handout ${type}`);
    const { method, document } = bot.sent.at(-1);
    assert.equal(method, 'sendDocument', `${type}: ${bot.sent.at(-1).text}`);
    assert.deepEqual(document, type === 'added' ? { name: FILE, bytes: Buffer.from(TALK) } : { name: `Handout ${type}.${type}`, bytes: (await get({ type })).bytes });
  }
  assert.deepEqual(bot.errors, []);
});

test('no tool of the model needs a route that is for the owner', async t => {
  for (const name of NAMES) await writeFile(join(root, name, 'data.json'), JSON.stringify({ name, taken: 1, sections: Object.fromEntries(
    ['grades', 'assignments', 'quizzes', 'due', 'announcements', 'content'].map(section => [section, { state: 'ok', items: [] }])) }));
  await add('1103 week 5 lecture');
  const { model } = await serve(t, createService({ root, transcripts: true, xsite: { check: async () => ({ state: 'active' }), snapshot: async () => ({}), allForums: async () => ({ failed: [] }),
    download: async () => [], forums: async () => ({ state: 'ok', name: 'x', topics: [] }), recordings: async () => [],
    watch: async () => ({ passcode: 'x', link: 'x' }) } }));
  const routes = new Set();
  const client = new Client({ name: 'test', version: '1' });
  const [one, two] = InMemoryTransport.createLinkedPair();
  await createMcpServer(new Proxy({}, { get: (_, route) => input => (routes.add(route), model[route](input)) })).connect(one);
  await client.connect(two);
  t.after(() => client.close());
  const { tools } = await client.listTools();
  for (const { name } of tools) {
    const { content } = await client.callTool({ name, arguments: { module: '1103', file: FILE, query: 'zebras', thread: 1, id: '00000000' } });
    assert.doesNotMatch(content[0].text, /OWNER_ONLY|NOT_FOUND|UNAUTHORIZED|FAILED|Quill|Invalid/, name);
  }
  assert.equal(routes.size, tools.length);
  assert.deepEqual([...routes].filter(route => OWNER_ROUTES.has(route)), []);
});

test('a name in the name of the file does not become its title', async () => {
  for (const [name, title] of [["Zed Quill's Zoom Meeting.vtt", 'Lecture'], ["Zed Quill's Personal Meeting Room week 7.vtt", 'Week 7'],
    ['GMT20261014-020534_Recording.transcript.vtt', '20261014']]) {
    const { file } = await add('1103', { name, data: base64(TALK.replace('Zebras', title.replace(/\W/g, ''))) });
    assert.equal(file, `${title} transcript.vtt`);
  }
});

// The bot, with a Telegram that holds one file.
function start({ xsite = service, bytes = Buffer.from(TALK), download } = {}) {
  const sent = [], errors = [], fetched = [];
  const bot = createBot({ xsite, userId: 1, report: error => errors.push(error.message),
    download: download ?? (async id => (fetched.push(id), bytes)),
    telegram: async (method, body) => { if (method !== 'answerCallbackQuery') sent.push({ method, ...body }); return { message_id: 9 }; } });
  const from = (id, type = 'private') => ({ chat: { id, type }, from: { id } });
  return { sent, errors, fetched,
    send: (caption, document = {}, who = from(1)) => bot.handle({ message: { ...who, message_id: 2, caption,
      document: { file_id: 'f', file_name: 'recording.vtt', file_size: 100, ...document } } }),
    say: text => bot.handle({ message: { ...from(1), message_id: 2, text } }),
    stranger: from(2), group: { ...from(1, 'group') },
    press: text => {
      const found = sent.at(-1).reply_markup.inline_keyboard.flat().find(entry => entry.text.includes(text));
      assert.ok(found && Buffer.byteLength(found.callback_data) <= 64, text);
      return bot.handle({ callback_query: { id: 'q', data: found.callback_data, from: { id: 1 }, message: { chat: { id: 1, type: 'private' }, message_id: 5 } } });
    },
    tap: data => bot.handle({ callback_query: { id: 'q', data, from: { id: 1 }, message: { chat: { id: 1, type: 'private' }, message_id: 5 } } }) };
}

test('sending a transcript says where it went, and Undo takes it away', async () => {
  const bot = start();
  await bot.send('1103 week 5 lecture');
  assert.match(bot.sent.at(-1).text, /Saved.*\n📘 INF1103 Programming\nWeek 5 Lecture transcript\.vtt/);
  assert.deepEqual(await visible(files), [FILE]);
  await bot.press('Undo');
  assert.match(bot.sent.at(-1).text, /Removed/);
  assert.deepEqual(await visible(files), []);
  await bot.send('1103 week 5 lecture');
  await bot.send('1103 week 5 lecture');
  assert.match(bot.sent.at(-1).text, /already there/i);
  // Undo is gone after a restart, so sending the file again is the way to remove it.
  const later = start();
  await later.send('1103 week 5 lecture');
  await later.press('Remove');
  assert.deepEqual(await visible(files), []);
});

test('the experiment is off unless it is switched on: nothing is fetched or saved, and what is there can still be removed', async () => {
  await add('1103 week 5 lecture');
  const off = createService({ root, xsite: {} });
  await assert.rejects(off.addfile({ name: 'a.vtt', caption: '1102 week 5', data: base64(TALK) }), { code: 'EXPERIMENT_OFF' });
  const bot = start({ xsite: off });
  await bot.send('1102 week 5 lecture');
  assert.match(bot.sent.at(-1).text, /experiment and is switched off/);
  assert.deepEqual(bot.fetched, []);
  assert.deepEqual(await visible(join(root, NAMES[1], 'files')), []);
  assert.equal((await off.dropfile({ module: NAMES[2], file: FILE })).state, 'removed');
});

test('a model is told what a transcript is, together with its words', async () => {
  await add('1103 week 5 lecture');
  for (const text of [await service.read({ module: NAMES[2], file: FILE }), await service.search({ query: 'zebras' })]) {
    assert.match(text, /can mishear words.*may be a student's/);
  }
});

test('without a caption it asks for the module with buttons', async () => {
  const bot = start();
  await bot.send(undefined, { file_name: 'week 7 lecture.vtt' });
  assert.deepEqual(bot.sent.at(-1).reply_markup.inline_keyboard.flat().map(({ text }) => text.slice(0, 7)), ['INF1102', 'INF1103', 'UCS1001', 'UCS1001', 'INF1001']);
  await bot.press('INF1103');
  assert.deepEqual(await visible(files), ['Week 7 Lecture transcript.vtt']);
  assert.equal(bot.sent.at(-1).method, 'editMessageText');
  for (const kind of ['addto', 'unadd']) {
    await bot.tap(`${kind}|gone`);
    assert.match(bot.sent.at(-1).text, /expired/);
  }
});

test('strangers and groups are ignored, and a wrong or large file is not even fetched', async () => {
  const bot = start();
  await bot.send('1103 week 5', {}, bot.stranger);
  await bot.send('1103 week 5', {}, bot.group);
  assert.deepEqual([bot.sent, bot.fetched], [[], []]);
  await bot.send('1103 week 5', { file_name: 'slides.pdf' });
  assert.match(bot.sent.at(-1).text, /\.vtt, \.srt or \.txt/);
  await bot.send('1103 week 5', { file_size: MAX_ADDED + 1 });
  assert.match(bot.sent.at(-1).text, /too large/i);
  assert.deepEqual(bot.fetched, []);
  const zip = start({ bytes: Buffer.from([0x50, 0x4b, 3, 4, 0, 0]) });
  await zip.send('1103 week 5');
  assert.match(zip.sent.at(-1).text, /not text/);
  assert.deepEqual(await visible(files), []);
});

test('the bot token is in no error, whatever goes wrong while fetching', async () => {
  const token = '12345:SECRET';
  const answer = (status, chunks = ['hello']) => async () => new Response(new ReadableStream({
    start(stream) { chunks.forEach(chunk => stream.enqueue(Buffer.from(chunk))); stream.close(); } }), { status });
  const asked = [];
  const get = (fetch, file = { file_path: 'documents/file 1.vtt' }) => fileFrom({ token, fetch: (...input) => { asked.push(input[0]); return fetch(...input); },
    telegram: async () => { if (file instanceof Error) throw file; return file; } });
  assert.equal(String(await get(answer(200))('f', 10)), 'hello');
  assert.equal(String(asked[0]), 'https://api.telegram.org/file/bot12345:SECRET/documents/file%201.vtt');
  const failures = [get(answer(404)), get(async url => { throw new TypeError(`fetch failed ${url}`); }), get(answer(200), {}),
    get(answer(200), new Error('Telegram getFile failed to connect')), get(answer(200, ['12345678', '12345678']))];
  for (const [i, download] of failures.entries()) {
    const error = await download('f', 10).then(() => assert.fail(`no error ${i}`), found => found);
    assert.ok(!`${error.stack} ${error.cause}`.includes('SECRET'), `error ${i}`);
    const bot = start({ download: id => download(id, 10) });
    await bot.send('1103 week 5');
    assert.ok(!JSON.stringify([bot.sent, bot.errors]).includes('SECRET'));
    assert.match(bot.sent.at(-1).text, i === 4 ? /too large/i : /Telegram did not hand over/);
  }
});

test('a download that does not stop is cut off at the limit', async () => {
  let given = 0, stopped = false;
  const endless = new ReadableStream({ pull(stream) { given += 1000; stream.enqueue(new Uint8Array(1000)); }, cancel() { stopped = true; } });
  const get = fileFrom({ token: 'x', telegram: async () => ({ file_path: 'a.vtt' }), fetch: async () => new Response(endless, { headers: { 'content-length': '10' } }) });
  await assert.rejects(get('f', 5000), { code: 'TOO_LARGE' });
  assert.ok(stopped && given < 10_000, `${given} bytes read`);
  const exact = fileFrom({ token: 'x', telegram: async () => ({ file_path: 'a.vtt' }), fetch: async () => new Response('12345') });
  assert.equal((await exact('f', 5)).length, 5);
});
