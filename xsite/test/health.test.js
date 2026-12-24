// Does the tool notice when it stops working? Every way xSiTe can fail or go quiet, with a made-up xSiTe.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { XsiteError } from '../core/config.js';
import { saveFiles } from '../core/download.js';
import { findFiles } from '../core/find.js';
import { writeForums } from '../core/forums.js';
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
    snapshot: async () => { if (site.error) throw site.error; return writeSnapshot(root, site.none ? [] : modules(), now); },
    allForums: async () => {
      if (!site.posts) return { failed: site.forums };
      const posts = Array.from({ length: 6 }, (_, id) => ({ id, thread: 1, parent: null, subject: 's', text: 'hello', posted: null }));
      const found = { gone: { state: 'unavailable', topics: [] }, empty: { state: 'ok', topics: [] },
        broken: { state: 'ok', topics: [{ id: 1, state: 'failed', posts: [] }] },
        ok: { state: 'ok', topics: [{ id: 1, forum: 'F', title: 'T', state: 'ok', posts }] } }[site.posts];
      return { failed: await writeForums(await folderFor(root, { id: 42, name: 'Programming' }), 'Programming', found, now).then(() => [], () => ['Programming']) };
    },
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
  ['a list that empties without an error', () => { site.sections.announcements = []; }, /announcements went from 4 to 0/],
  ['a list that cannot be read', () => { site.states.grades = 'failed'; }, /grades could not be read/],
  ['forums that cannot be read', () => { site.forums = ['Programming']; }, /forums could not be read/],
  ['a file that does not download', () => { site.sections.content.push(topic(9, 'Lost')); }, /1 files did not download: Lost/],
]) {
  test(`notices ${what}, warns until the owner was told, and keeps showing it`, async () => {
    await service.refresh();
    breakIt();
    const first = await later();
    assert.match(first.fresh.join(), says);
    assert.match((await later()).fresh.join(), says); // Someone else's refresh does not use the warning up.
    await service.health({ told: first.fresh });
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

test('no modules at all is a problem and not a good reading', async () => {
  await service.refresh();
  site.none = true;
  for (let day = 0; day < 3; day += 1) assert.match((await later()).problems.join(), /listed no modules/);
  assert.match(await service.activity(), /^NOTE/);
  assert.doesNotMatch(await service.health(), /^Working\./);
});

for (const posts of ['gone', 'empty', 'broken']) {
  test(`forums that become ${posts} are noticed, and their posts are kept`, async () => {
    site.posts = 'ok';
    assert.deepEqual((await service.refresh()).problems, []);
    site.posts = posts;
    assert.match((await later()).problems.join(), /forum/);
    const data = JSON.parse(await readFile(join(await folderFor(root, { id: 42 }), 'forums.json'), 'utf8'));
    assert.equal(data.topics[0].posts.length, 6);
  });
}

test('a list that xSiTe suddenly refuses is kept for a week, then believed', async () => {
  await service.refresh();
  site.states.announcements = 'unavailable';
  assert.match((await later()).problems.join(), /announcements could not be read/);
  assert.match(await service.module({ module: 'programming' }), /News 4/);
  for (let day = 0; day < 15; day += 1) await later();
  assert.deepEqual((await later()).problems, []);
});

for (const [what, change, says] of [
  ['titles', item => ({ ...item, title: undefined }), /titles went from 7 to 3/],
  ['texts', item => ({ ...item, body: '' }), /announcement texts went from 4 to 0/],
]) {
  test(`notices when ${what} disappear although the list is as long as before`, async () => {
    await service.refresh();
    site.sections.announcements = site.sections.announcements.map(change);
    assert.match((await later()).problems.join(), says);
  });
}

test('a lecturer clearing a list is a problem for a week and then normal', async () => {
  await service.refresh();
  site.sections.announcements = [];
  await later();
  for (let day = 0; day < 8; day += 1) await later();
  assert.deepEqual((await later()).problems, []);
});

for (const name of ['.health.json', 'data.json', '.saved.json', 'forums.json', '.text']) {
  test(`a damaged ${name} breaks nothing and is repaired by the next refresh`, async () => {
    site.posts = 'ok';
    await service.refresh();
    const folder = await folderFor(root, { id: 42 });
    const files = (await readdir(join(folder, 'files'))).filter(file => !file.startsWith('.'));
    const path = { '.health.json': join(root, name), '.saved.json': join(folder, 'files', name),
      '.text': join(folder, 'files', '.text', 'Week 1 Lab.txt.json') }[name] ?? join(folder, name);
    await writeFile(path, '{"half');
    for (const ask of ['activity', 'health']) await service[ask]({});
    await service.search({ query: 'binary' });
    assert.deepEqual((await later()).problems, []);
    assert.deepEqual((await readdir(join(folder, 'files'))).filter(file => !file.startsWith('.')), files);
    assert.match(await service.search({ query: 'binary trees' }), /Week 1 Lab/);
  });
}

test('a cleared file is read without xSiTe, and gets its own name back when fetched', async () => {
  site.sections.content = [topic(1, 'notes'), topic(2, 'notes')];
  site.files = { 1: 'first', 2: 'second' };
  await service.refresh();
  const files = join(await folderFor(root, { id: 42 }), 'files');
  const saved = JSON.parse(await readFile(join(files, '.saved.json'), 'utf8'));
  for (const entry of Object.values(saved)) { entry.evicted = true; await rm(join(files, entry.name)); }
  await writeFile(join(files, '.saved.json'), JSON.stringify(saved));
  assert.match(await service.read({ module: 'programming', file: 'notes (2).txt' }), /second/);
  assert.deepEqual((await readdir(files)).filter(name => !name.startsWith('.')), []); // Nothing was fetched.
  const { name, data } = await service.file({ module: 'programming', file: 'notes (2).txt' });
  assert.deepEqual([name, Buffer.from(data, 'base64').toString()], ['notes (2).txt', 'second']);
});

test('a first refresh that fails still says how old the lists are', async () => {
  await service.refresh();
  await rm(join(root, '.health.json'));
  now += 30 * DAY;
  site.error = new XsiteError('LOGIN_REQUIRED', 'Not signed in.');
  await service.refresh();
  assert.match(await service.activity(), /^NOTE: xSiTe was last read/);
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
  for (const answer of [service.search({ query: 'binary' }), service.activity(), service.module({ module: 'programming' })]) {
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
  let heard;
  const run = async (date, result) => {
    const sent = [];
    heard = [];
    const bot = createBot({ userId: 1, now: () => Date.parse(date), telegram: async (_, body) => { sent.push(body.text); },
      xsite: { refresh: async () => ({ state: 'done', ...result }), health: async ({ told } = {}) => { heard.push(...told ?? []); return 'Working.'; } } });
    await bot.daily(1);
    return sent;
  };
  assert.deepEqual(await run('2026-10-01T00:00:00Z', { problems: ['old one'], fresh: [] }), []);
  assert.deepEqual(await run('2026-10-01T00:00:00Z', { fresh: ['Maths: grades could not be read.'] }),
    ['xSiTe was read, but this stopped working:\n• Maths: grades could not be read.']);
  assert.deepEqual(heard, ['Maths: grades could not be read.']);
  assert.deepEqual(await run('2026-10-05T00:00:00Z', { fresh: [] }), ['Weekly check. Working.']);
});

test('a checkup dated in the future, from a wrong clock, does not hide that the lists are old', async () => {
  await service.refresh();
  const path = join(root, '.health.json');
  await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), good: now + 365 * DAY }));
  now += 10 * DAY;
  assert.match(await service.activity(), /^NOTE: xSiTe was last read/);
});
