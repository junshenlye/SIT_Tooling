// Saved and recent files, and browsing them from Telegram. All fakes.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { describe } from '../core/catalog.js';
import { saveFiles } from '../core/download.js';
import { evict } from '../core/retention.js';
import { createShelf } from '../core/shelf.js';
import { createService } from '../server/service.js';
import { createBot } from '../telegram/bot.js';

const DAY = 86_400_000;
const names = ['INF1103_Week1_Lab', 'Week1_Introduction', 'Assignment 1 brief'];
const items = names.map((title, i) => ({ id: i + 1, title, type: 'txt', modified: 'a' }));
const get = async () => ({ status: 200, bytes: Buffer.from('text') });
let root, folder, files, service;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sit-files-'));
  folder = join(root, 'Programming_42');
  files = join(folder, 'files');
  await mkdir(folder);
  await saveFiles(files, items, get);
  service = createService({ root, xsite: {
    download: async () => { throw Object.assign(new Error('signed out'), { code: 'LOGIN_REQUIRED' }); },
  } });
});
afterEach(() => rm(root, { recursive: true, force: true }));
const makeOld = async () => {
  const then = new Date(Date.now() - 9 * DAY);
  for (const name of names) await utimes(join(files, `${name}.txt`), then, then).catch(() => {});
};

test('files are sorted into categories with readable titles', () => {
  for (const [name, category, title] of [
    ['INF1103_Week1_Lab.pdf', 'Labs', 'Week 1 Lab · PDF'],
    ['Week1_Introduction.pdf', 'Lectures', 'Week 1 Introduction · PDF'],
    ['Tutorial3.docx', 'Tutorials', 'Tutorial 3 · DOCX'],
    ['Project requirements.pdf', 'Assignments', 'Project requirements · PDF'],
    ['deck.pptx', 'Lectures', 'deck · PPTX'],
    ['data.csv', 'Other', 'data · CSV'],
    ['syllabus.pdf', 'Other', 'syllabus · PDF'],
  ]) assert.deepEqual(describe(name), { category, title }, name);
});

test('a saved file survives the cleanup, until it is taken off', async () => {
  assert.deepEqual(await service.pin({ module: 'programming', file: 'brief' }),
    { state: 'saved', file: 'Assignment 1 brief.txt' });
  await makeOld();
  const shelf = createShelf(root);
  assert.equal(await evict(folder, 3, Date.now(), await shelf.savedIn(folder)), 2);
  assert.deepEqual((await readdir(files)).filter(name => !name.startsWith('.')), ['Assignment 1 brief.txt']);
  // It opens although xSiTe is signed out.
  assert.equal((await service.file({ module: 'programming', file: 'brief' })).name, 'Assignment 1 brief.txt');
  await service.pin({ module: 'programming', file: 'brief', remove: true });
  await makeOld();
  assert.equal(await evict(folder, 3, Date.now(), await shelf.savedIn(folder)), 1);
});

test('the refresh cleanup leaves saved files alone', async () => {
  const module = { id: 42, name: 'Programming', open: true };
  const server = createService({ root, days: 3, xsite: {
    snapshot: async () => {}, allForums: async () => ({ failed: [] }), modules: async () => [module], download: async () => [],
  } });
  await server.pin({ module: 'programming', file: 'brief' });
  await makeOld();
  assert.equal((await server.refresh()).state, 'done');
  assert.deepEqual((await readdir(files)).filter(name => !name.startsWith('.')), ['Assignment 1 brief.txt']);
});

test('a list that cannot be read stops the cleanup, and is not overwritten', async () => {
  await writeFile(join(root, '.shelf.json'), '{ broken');
  await assert.rejects(createShelf(root).savedIn(folder), { code: 'BAD_SHELF' });
  await assert.rejects(service.pin({ module: 'programming', file: 'brief' }), { code: 'BAD_SHELF' });
  assert.equal((await service.file({ module: 'programming', file: 'brief' })).name, 'Assignment 1 brief.txt');
});

test('opened files are listed as recent, newest first and once each', async () => {
  await service.read({ module: 'programming', file: 'brief' });
  await service.file({ module: 'programming', file: 'introduction' });
  await service.read({ module: 'programming', file: 'brief' });
  assert.deepEqual((await service.shelf()).recent.map(entry => entry.file),
    ['Assignment 1 brief.txt', 'Week1_Introduction.txt']);
});

test('saves made at the same moment are all kept', async () => {
  await Promise.all(names.map(name => service.pin({ module: 'programming', file: `${name}.txt` })));
  assert.equal((await service.shelf()).saved.length, 3);
});

test('an entry whose file no longer exists is not shown', async () => {
  await createShelf(root).save(folder, 'gone.pdf');
  assert.deepEqual((await service.shelf()).saved, []);
});

test('checking a module from /files asks for that module by id', async () => {
  const asked = [];
  const server = createService({ root, xsite: { download: async options => (asked.push(options.moduleId), []) } });
  await server.download({ module: 'Programming_42' });
  assert.deepEqual(asked, ['42']);
});

test('/files reaches a file in three taps, without typing a name', async () => {
  await service.pin({ module: 'programming', file: 'brief' });
  const sent = [];
  const bot = createBot({ xsite: service, userId: 1,
    telegram: async (method, body) => { sent.push({ method, ...body }); } });
  const chat = { id: 1, type: 'private' };
  const tap = async label => {
    const all = sent.at(-1).reply_markup.inline_keyboard.flat();
    const found = all.find(entry => entry.text.replace(/^\d+\. /, '').startsWith(label));
    assert.ok(found, `${label} not in: ${all.map(entry => entry.text).join(' | ')}`);
    assert.ok(Buffer.byteLength(found.callback_data) <= 64);
    await bot.handle({ callback_query: { id: 'q', data: found.callback_data, from: { id: 1 },
      message: { chat, message_id: 5 } } });
    if (sent.at(-1).method === 'answerCallbackQuery') sent.pop();
  };
  const taps = async (...labels) => {
    await bot.handle({ message: { text: '/files', chat, from: { id: 1 }, message_id: 2 } });
    for (const label of labels) {
      await tap(label);
      for (let i = sent.length - 1; i >= 0; i -= 1) if (sent[i].method === 'answerCallbackQuery') sent.splice(i, 1);
    }
    return sent.at(-1);
  };
  const got = await taps('Programming', 'Labs', 'Week 1 Lab');
  assert.equal(got.method, 'sendDocument');
  assert.equal(got.document.name, 'INF1103_Week1_Lab.txt');
  assert.equal((await taps('⭐ Saved', 'Assignment 1 brief')).document.name, 'Assignment 1 brief.txt');
  assert.equal((await taps('🕘 Recent', 'Week 1 Lab')).method, 'sendDocument');
  assert.equal((await taps('Programming', 'Labs', '‹ Back', '‹ Back')).text, 'Your files');
});

test('a long category is split into pages', async () => {
  const many = Array.from({ length: 45 }, (_, i) => ({ id: 100 + i, title: `Lecture ${i + 1}`, type: 'txt', modified: 'a' }));
  await saveFiles(files, many, get);
  const sent = [];
  const bot = createBot({ xsite: service, userId: 1,
    telegram: async (method, body) => { if (method !== 'answerCallbackQuery') sent.push(body); } });
  const chat = { id: 1, type: 'private' };
  const press = label => bot.handle({ callback_query: { id: 'q', from: { id: 1 }, message: { chat, message_id: 5 },
    data: sent.at(-1).reply_markup.inline_keyboard.flat().find(entry => entry.text.replace(/^\d+\. /, '').startsWith(label)).callback_data } });
  await bot.handle({ message: { text: '/files', chat, from: { id: 1 }, message_id: 2 } });
  await press('Programming');
  await press('Lectures');
  assert.equal(sent.at(-1).reply_markup.inline_keyboard.length, 21);
  await press('More');
  assert.deepEqual(sent.at(-1).reply_markup.inline_keyboard.at(-1).map(entry => entry.text), ['‹ Back', 'Previous', 'More']);
});
