// Sync's storage, trimesters and finding things, with a made-up xSiTe. Nothing is real.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { collectModule, pageGet } from '../core/collect.js';
import { deadlines, list, open, search } from '../core/library.js';
import { folderFor, writeModule } from '../core/store.js';
import { inTerm, termOf } from '../core/term.js';

const NOW = Date.parse('2026-10-01T00:00:00Z');
let directory;
let root;

// The first entry whose key is in the path answers; a number is an error status.
function fake(changed = {}) {
  const answers = {
    '/myItems/due/': { Objects: [{ OrgUnitId: '42', ItemId: 3, ItemName: 'Reading', DueDate: '2026-10-08T00:00:00Z' }], Next: null },
    '/news/': [{ Id: 1, Title: 'Submission format', Body: { Text: 'Submit the routing report as one PDF.' },
      StartDate: '2026-09-28T00:00:00Z', Attachments: [{ FileId: 5, FileName: 'template.docx' }] }],
    '/myGradeValues/': [{ GradeObjectIdentifier: '5', GradeObjectName: 'Quiz 1', DisplayedGrade: '80 %' }],
    '/mysubmissions/': [],
    '/dropbox/folders/': [{ Id: 7, Name: 'Lab 1', DueDate: '2026-10-05T15:59:00Z',
      CustomInstructions: { Text: 'Configure OSPF on three routers and capture the neighbour table.' } }],
    '/quizzes/': { Objects: [{ QuizId: 1, Name: 'First quiz' }], Next: null },
    '/content/toc': { Modules: [{ Title: 'Week 1', Topics: [
      { TopicId: 11, Title: 'Router manual', TypeIdentifier: 'Link', Url: 'https://example.test/manual' }] }] },
    ...changed,
  };
  return async path => {
    const key = Object.keys(answers).find(key => path.includes(key));
    const answer = answers[key];
    return typeof answer === 'number' ? { status: answer, body: null } : { status: 200, body: answer };
  };
}

const MODULE = { id: 42, name: 'Computer Networks', code: 'INF1006', start: '2026-09-01T00:00:00Z', end: '2026-12-20T00:00:00Z' };
const OLD = { id: 9, name: 'Programming', code: 'INF1001', start: '2026-05-04T00:00:00Z', end: '2026-08-15T00:00:00Z' };

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'sit-retrieval-'));
  root = join(directory, 'snapshot');
  for (const module of [MODULE, OLD]) {
    const folder = await folderFor(root, module);
    await writeModule(folder, await collectModule(fake(), '/d2l/api/le/1.90', module), NOW);
  }
  const folder = await folderFor(root, MODULE);
  await mkdir(join(folder, 'files'), { recursive: true });
  await writeFile(join(folder, 'files', 'Week 2.pptx'), zipSync({
    'ppt/slides/slide1.xml': strToU8('<a:p><a:t>Welcome</a:t></a:p>'),
    'ppt/slides/slide2.xml': strToU8('<a:p><a:t>OSPF elects a designated router</a:t></a:p>') }));
  await writeFile(join(folder, 'files', 'long.txt'), 'x'.repeat(9000));
  await writeFile(join(folder, 'forums.json'), JSON.stringify({ state: 'ok', taken: NOW, topics: [
    { id: 5, forum: 'F', title: 'Questions', state: 'ok', posts: [
      { id: 10, thread: 10, parent: null, subject: 'Wireshark', author: 'Ann', posted: '2026-09-30T00:00:00Z',
        text: 'Which capture filter?', mine: false },
      { id: 11, thread: 10, parent: 10, subject: '', author: 'Me', posted: '2026-09-30T01:00:00Z',
        text: 'Use ospf.', mine: true }] }] }));
});
after(() => rm(directory, { recursive: true, force: true }));

const find = input => search(input, root, NOW);

test('puts a module in a trimester by when it starts', () => {
  assert.deepEqual(['2026-08-31', '2027-01-05', '2026-05-04', null].map(termOf),
    ['AY2026-T1', 'AY2026-T2', 'AY2025-T3', 'no-term']);
  const modules = [{ term: 'AY2025-T3', ...OLD }, { term: 'AY2026-T1', ...MODULE }];
  assert.equal(inTerm(modules, 'previous', NOW)[0].id, 9);
  assert.equal(inTerm(modules, undefined, NOW)[0].id, 42);
  assert.equal(inTerm(modules, undefined, Date.parse('2027-06-01'))[0].id, 42, 'a break shows the newest');
  assert.throws(() => inTerm(modules, 'AY2001-T1', NOW), { code: 'NO_SUCH_TERM' });
});

test('finds assignment instructions, slides and forum posts, in this trimester only', async () => {
  const text = await find({ query: 'ospf' });
  assert.match(text, /in 1 module/);
  assert.match(text, /\[42\/brief\/7\][\s\S]*Configure OSPF/);
  assert.match(text, /\[42\/file\/Week%202\.pptx#2\].*slide 2/);
  assert.match(text, /\[42\/forum\/10\]/);
  assert.doesNotMatch(text, /Programming/);
  assert.match(await find({ query: 'routing report', term: 'previous' }), /Programming · announcement/);
  assert.match(await find({ query: 'routing report', term: 'all' }), /in 2 module/);
});

test('filters by kind and date, and keeps results short', async () => {
  assert.doesNotMatch(await find({ query: 'ospf', types: ['brief'] }), /forum|slide/);
  assert.match(await find({ query: 'submission', since: '2026-09-29' }), /Nothing found/);
  assert.match(await find({ query: 'ospf', limit: 1 }), /^1 of 3 matches/);
  assert.match(await find({ query: 'ospf zebra' }), /these hold some/);
  await assert.rejects(find({ query: 'x y', types: ['video'] }), { code: 'INVALID_REQUEST' });
});

test('opens one result, one slide or one part at a time', async () => {
  assert.match(await open({ ref: '42/brief/7' }, root, NOW), /Due .*\n\nConfigure OSPF/);
  const slide = await open({ ref: '42/file/Week%202.pptx#2' }, root, NOW);
  assert.match(slide, /slide 2[\s\S]*designated router/);
  assert.doesNotMatch(slide, /Welcome/);
  assert.match(await open({ ref: '42/file/long.txt' }, root, NOW), /1000 characters more: open again with offset 8000/);
  assert.match(await open({ ref: '42/forum/10' }, root, NOW), /\*\*Me\*\* \(you\)/);
  await assert.rejects(open({ ref: '42/file/..%2Fdata.json' }, root, NOW), { code: 'NO_SUCH_ITEM' });
});

test('lists counts first, then names with refs', async () => {
  const all = await list({}, root, NOW);
  assert.match(all, /Computer Networks \(AY2026-T1\): 1 brief, 1 announcement, 2 file, 1 forum, 1 link/);
  assert.doesNotMatch(all, /Programming/);
  const one = await list({ module: 'networks', types: ['forum'] }, root, NOW);
  assert.match(one, /\[42\/forum\/10\] Questions: Wireshark \(1 replies.*you posted\)/);
  assert.doesNotMatch(one, /Lab 1/);
  assert.match(await list({ module: 'programming' }, root, NOW), /Programming \(AY2025-T3\)/);
});

test('a web page is searched as words, not markup', async () => {
  const folder = await folderFor(root, OLD);
  await mkdir(join(folder, 'files'), { recursive: true });
  await writeFile(join(folder, 'files', 'page.html'), '<style>.zebra{}</style><p>Recursion &amp; stacks</p>');
  assert.match(await find({ query: 'recursion stacks', term: 'previous' }), /Recursion & stacks/);
  assert.match(await find({ query: 'zebra', term: 'previous' }), /Nothing found/);
});

test('lists the dates teachers set, and says they are hints', async () => {
  const text = await deadlines({}, root, NOW);
  assert.match(text, /search announcements and files/);
  assert.match(text, /Lab 1 \(Computer Networks\) \[42\/brief\/7\][\s\S]*Reading/);
});

test('a failed read keeps the old items and is reported', async () => {
  const folder = await folderFor(join(directory, 'again'), MODULE);
  await writeModule(folder, await collectModule(fake(), '', MODULE), NOW);
  const data = await writeModule(folder, await collectModule(fake({ '/myGradeValues/': 500 }), '', MODULE), NOW);
  assert.equal(data.sections.grades.state, 'stale');
  assert.equal(data.sections.grades.items[0].grade, '80 %');
  assert.match(await list({}, join(directory, 'again'), NOW), /Not fully read: grades/);
  if (process.platform !== 'win32') assert.equal((await stat(join(folder, 'data.json'))).mode & 0o777, 0o600);
  assert.doesNotMatch(await readFile(join(folder, 'data.json'), 'utf8'), /submitted/);
});

test('tries a read again once when the failure may pass, and not when refused', async () => {
  for (const [statuses, calls, last] of [[[0, 200], 2, 200], [[503, 503, 200], 2, 503], [[403, 200], 1, 403]]) {
    let count = 0;
    const page = { evaluate: async () => ({ status: statuses[count++], body: null }) };
    assert.equal((await pageGet(page, 0)('/x')).status, last);
    assert.equal(count, calls);
  }
});
