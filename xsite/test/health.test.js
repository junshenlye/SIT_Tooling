// Does the tool notice when it stops working? Every way xSiTe can fail or go quiet, with a made-up xSiTe.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { XsiteError } from '../core/config.js';
import { saveFiles } from '../core/download.js';
import { findFiles } from '../core/find.js';
import { folderFor, writeSnapshot } from '../core/snapshot.js';
import { createService } from '../server/service.js';
import { createBot } from '../telegram/bot.js';

const DAY = 86_400_000;
const PARTS = ['announcements', 'grades', 'assignments', 'quizzes', 'due', 'content'];
const words = 'binary search trees keep their elements ordered between children';
let root, now, site, service;

// What xSiTe holds. A test changes it and refreshes.
const topic = (id, title, extra) => ({ id, title, section: 'Week 1', type: 'txt', modified: 'a', ...extra });
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sit-health-'));
  now = Date.parse('2026-10-01T00:00:00Z');
  site = {
    sections: { announcements: [1, 2, 3, 4].map(id => ({ id, title: `News ${id}`, body: 'text', posted: null })),
      content: [topic(1, 'Week 1 Lab'), topic(2, 'Week 2 Lecture'), topic(3, 'Weeks 1 and 2 quiz answers')] },
    states: {}, files: { 1: words, 2: `${words} again`, 3: words }, forums: [], error: null, extra: 0,
  };
  const modules = () => [{ id: 42, name: 'Programming' }, ...Array.from({ length: site.extra }, (_, i) => ({ id: i, name: `Extra ${i}` }))]
    .map(module => ({ ...module, unread: 0, sections: Object.fromEntries(PARTS.map(part =>
      [part, { state: site.states[part] ?? 'ok', items: site.states[part] ? [] : module.id === 42 ? site.sections[part] ?? [] : [] }])) }));
  service = createService({ root, now: () => now, patience: 5000, xsite: {
    snapshot: async () => { if (site.error) throw site.error; await writeSnapshot(root, modules(), now); },
    allForums: async () => ({ failed: site.forums }),
    modules: async () => [],
    download: async ({ ids } = {}) => {
      const folder = await folderFor(root, { id: 42, name: 'Programming' });
      const items = site.sections.content.filter(item => !ids || ids.includes(String(item.id)));
      return [{ name: 'Programming', state: 'ok', folder, ...await saveFiles(join(folder, 'files'), items,
        async item => site.files[item.id] ? { status: 200, bytes: Buffer.from(site.files[item.id]) } : { status: 404 }, undefined, ids) }];
    },
  } });
});
afterEach(() => rm(root, { recursive: true, force: true }));
const later = async () => { now += DAY; return service.refresh(); };

test('after one refresh every file can be searched, without asking for a download', async () => {
  assert.deepEqual((await service.refresh()).problems, []);
  assert.match(await service.search({ query: 'binary trees' }), /Week 1 Lab/);
  assert.match(await service.health(), /^Working\.[\s\S]*3 of 3 files searchable/);
});

for (const [what, breakIt, says] of [
  ['a list that empties without an error', () => { site.sections.announcements = []; }, /announcements is empty and had 4/],
  ['a list that cannot be read', () => { site.states.grades = 'failed'; }, /grades could not be read/],
  ['forums that cannot be read', () => { site.forums = ['Programming']; }, /forums could not be read/],
  ['a file that does not download', () => { site.sections.content.push(topic(9, 'Lost')); }, /1 files did not download: Lost/],
]) {
  test(`notices ${what}, says it once as new, and keeps showing it`, async () => {
    await service.refresh();
    breakIt();
    const first = await later();
    assert.match(first.fresh.join(), says);
    const second = await later();
    assert.deepEqual(second.fresh, []);
    assert.match(second.problems.join(), says);
    assert.match(await service.health(), says);
  });
}

test('notices when most modules disappear', async () => {
  site.extra = 5;
  await service.refresh();
  site.extra = 0;
  assert.match((await later()).problems.join(), /Only 1 modules were found; last time there were 6/);
});

test('a problem that is solved is gone', async () => {
  await service.refresh();
  const before = site.sections.announcements;
  site.sections.announcements = [];
  await later();
  site.sections.announcements = before;
  assert.deepEqual((await later()).problems, []);
});

test('answers from an old reading say so, and a failed refresh is reported', async () => {
  await service.refresh();
  assert.doesNotMatch(await service.search({ query: 'binary' }), /NOTE/);
  site.error = new XsiteError('PORTAL_UNAVAILABLE', 'Could not reach xSiTe.');
  now += 2 * DAY;
  await service.refresh();
  for (const answer of [service.search({ query: 'binary' }), service.tasks(), service.module({ module: 'programming' })]) {
    assert.match(await answer, /^NOTE: xSiTe was last read/);
  }
  assert.match(await service.health(), /last refresh failed: Could not reach xSiTe/);
});

test('the text of a file cleared long ago is fetched again', async () => {
  await service.refresh();
  const folder = await folderFor(root, { id: 42 });
  const record = join(folder, 'files', '.saved.json');
  const saved = JSON.parse(await readFile(record, 'utf8'));
  saved[1].evicted = true;
  await writeFile(record, JSON.stringify(saved));
  await rm(join(folder, 'files', '.text'), { recursive: true });
  await rm(join(folder, 'files', saved[1].name));
  assert.deepEqual((await later()).problems, []);
});

test('finds a file by the words a person uses, and asks when unsure', async () => {
  await service.refresh();
  const folder = await folderFor(root, { id: 42 });
  const names = async query => (await findFiles(folder, query)).map(entry => entry.name);
  assert.deepEqual(await names('wk 2 lec'), ['Week 2 Lecture.txt']);
  assert.deepEqual(await names('week 01 lab'), ['Week 1 Lab.txt']);
  assert.deepEqual(await names('week 7'), []);
  assert.match(await service.read({ module: 'programming', file: 'lab week 1' }), /^# Week 1 Lab\.txt/);
  // One is named so and others sit in the section "Week 1": not sure enough to choose.
  await assert.rejects(service.read({ module: 'programming', file: 'wk 1' }), { code: 'SEVERAL_FILES' });
});

test('a file that was put on xSiTe since the last refresh is fetched when asked for', async () => {
  await service.refresh();
  site.files[8] = 'fresh words';
  site.sections.content.push(topic(8, 'Week 8 Lab'));
  const folder = await folderFor(root, { id: 42 });
  const data = JSON.parse(await readFile(join(folder, 'data.json'), 'utf8'));
  data.sections.content.items = site.sections.content;
  await writeFile(join(folder, 'data.json'), JSON.stringify(data));
  assert.match(await service.read({ module: 'programming', file: 'week 8 lab' }), /fresh words/);
});

test('an outline gives the start of every page', async () => {
  site.files[1] = '--- page 1 ---\nIntro\n\n--- page 2 ---\nTrees and more';
  await service.refresh();
  assert.match(await service.read({ module: 'programming', file: 'week 1 lab', outline: true }), /1\. Intro\n2\. Trees and more/);
});

test('typing words to the bot gives a button that sends the file', async () => {
  await service.refresh();
  const sent = [];
  const bot = createBot({ xsite: service, userId: 1, telegram: async (method, body) => { sent.push({ method, ...body }); } });
  const chat = { id: 1, type: 'private' };
  const type = text => bot.handle({ message: { text, chat, from: { id: 1 }, message_id: 2 } });
  await type('programming week 1 lab');
  const [[button]] = sent.at(-1).reply_markup.inline_keyboard;
  await bot.handle({ callback_query: { id: 'q', data: button.callback_data, from: { id: 1 }, message: { chat, message_id: 5 } } });
  assert.equal(sent.at(-1).document.name, 'Week 1 Lab.txt');
  await type('nothing like this');
  assert.match(sent.at(-1).text, /No file matches/);
});

test('the daily message: quiet when well, one on a new problem, and a sign of life on Mondays', async () => {
  const run = async (date, result) => {
    const sent = [];
    const bot = createBot({ userId: 1, now: () => Date.parse(date), telegram: async (_, body) => { sent.push(body.text); },
      xsite: { refresh: async () => ({ state: 'done', ...result }), health: async () => 'Working.' } });
    await bot.daily(1);
    return sent;
  };
  assert.deepEqual(await run('2026-10-01T00:00:00Z', { problems: ['old one'], fresh: [] }), []);
  assert.deepEqual(await run('2026-10-01T00:00:00Z', { fresh: ['Maths: grades could not be read.'] }),
    ['xSiTe was read, but this stopped working:\n• Maths: grades could not be read.']);
  assert.deepEqual(await run('2026-10-05T00:00:00Z', { fresh: [] }), ['Weekly check. Working.']);
});
