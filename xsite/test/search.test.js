// Search, hints, briefs and page reading, on made-up modules. The last tests check rules on random input.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { readText } from '../core/files.js';
import { readBrief } from '../core/library.js';
import { hints, search } from '../core/search.js';

let root;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'sit-search-')); });
afterEach(() => rm(root, { recursive: true, force: true }));

const SECTIONS = ['grades', 'assignments', 'quizzes', 'due', 'announcements', 'content'];
async function module(name, { files = {}, ...sections } = {}) {
  const folder = join(root, name);
  await mkdir(join(folder, 'files'), { recursive: true });
  await writeFile(join(folder, 'summary.md'), `# ${name}\n`);
  await writeFile(join(folder, 'data.json'), JSON.stringify({ name, taken: '2026-12-01T00:00:00Z',
    sections: Object.fromEntries(SECTIONS.map(key => [key, { state: 'ok', items: sections[key] ?? [] }])) }));
  for (const [file, text] of Object.entries(files)) await writeFile(join(folder, 'files', file), text);
  return folder;
}
const pages = texts => texts.map((text, i) => `--- page ${i + 1} ---\n${text}`).join('\n\n');
const news = (title, body, posted = '2026-11-01T00:00:00Z') => ({ title, body, posted });

test('names the page, and lists a file once', async () => {
  await module('Maths_1', { files: { 'notes.txt': pages(['sets', 'graph colouring', 'graph trees']) } });
  const text = await search({ query: 'colouring graph' }, root);
  assert.match(text, /^- Maths \| file "notes\.txt" \| page 2, page 3\n {2}graph colouring$/);
});

test('a rare word outranks a common one', async () => {
  await module('Maths_1', { announcements: [...Array(9)].map((_, i) => news(`Note ${i}`, 'lecture lecture lecture'))
    .concat(news('Other', 'the lecture on induction')) });
  assert.match(await search({ query: 'lecture induction', limit: 1 }, root), /^- Maths \| announcement "Other"/);
});

test('says which words are nowhere', async () => {
  await module('Maths_1', { announcements: [news('Quiz', 'room list')] });
  assert.match(await search({ query: 'quiz zebra' }, root), /Not found anywhere: zebra\./);
  assert.match(await search({ query: 'zebra' }, root), /^Nothing found/);
  await assert.rejects(search({ query: '?!' }, root), { code: 'NO_WORDS' });
});

test('a cleared file can still be searched', async () => {
  const folder = await module('Maths_1', { files: { 'notes.txt': 'pigeonhole principle' } });
  await writeFile(join(folder, 'files', '.saved.json'),
    JSON.stringify({ 5: { name: 'notes.txt', evicted: true } }));
  await search({ query: 'pigeonhole' }, root);
  await rm(join(folder, 'files', 'notes.txt'));
  assert.match(await search({ query: 'pigeonhole' }, root), /file "notes\.txt"/);
});

test('a changed file is read again', async () => {
  const folder = await module('Maths_1', { files: { 'notes.txt': 'old words' } });
  await search({ query: 'old' }, root);
  await writeFile(join(folder, 'files', 'notes.txt'), 'something new entirely');
  assert.match(await search({ query: 'entirely' }, root), /notes\.txt/);
  assert.match(await search({ query: 'old' }, root), /^Nothing found/);
});

test('opening a file does not make its text be taken out again', async () => {
  const folder = await module('Maths_1', { files: { 'a.txt': 'real words' } });
  await search({ query: 'real' }, root);
  const kept = join(folder, 'files', '.text', 'a.txt.json');
  await writeFile(kept, JSON.stringify({ ...JSON.parse(await readFile(kept, 'utf8')), text: 'from the kept copy' }));
  await utimes(join(folder, 'files', 'a.txt'), new Date(), new Date(Date.now() + 5000));
  assert.match(await readText(folder, 'a.txt'), /from the kept copy/);
});

test('says when announcements could not be read', async () => {
  const folder = await module('Maths_1', { assignments: [{ title: 'Essay', due: null, submitted: null, score: null,
    instructions: 'Write 500 words' }] });
  const data = JSON.parse(await readFile(join(folder, 'data.json'), 'utf8'));
  data.sections.announcements.state = 'stale';
  await writeFile(join(folder, 'data.json'), JSON.stringify(data));
  assert.match(await readBrief('maths', undefined, 0, root), /## Announcements\n\n_Could not be read this time/);
  assert.match(await readBrief('maths', 'assignments', 0, root), /> Write 500 words/);
});

test('hints quote the newest announcement first', async () => {
  await module('Maths_1', { announcements: [
    news('Early', 'The quiz will cover Topics 1 to 3.', '2026-09-01T00:00:00Z'),
    news('Late', 'Lunch is at noon. The quiz will cover Topics 1 to 4.', '2026-10-01T00:00:00Z')] });
  const text = await hints({ module: 'maths' }, root);
  assert.ok(text.indexOf('Topics 1 to 4') < text.indexOf('Topics 1 to 3'));
  assert.doesNotMatch(text, /Lunch/);
});

test('a brief leaves out announcement text, and a part gives it', async () => {
  await module('Maths_1', { announcements: [news('Room change', 'Now in E2')] });
  const brief = await readBrief('maths', undefined, 0, root);
  assert.match(brief, /Room change/);
  assert.doesNotMatch(brief, /Now in E2/);
  assert.match(await readBrief('maths', 'announcements', 0, root), /Now in E2/);
  await assert.rejects(readBrief('maths', 'secrets', 0, root), { code: 'NO_SUCH_PART' });
});

test('bad pages are refused', async () => {
  const folder = await module('Maths_1', { files: { 'a.txt': pages(['x', 'y']), 'b.txt': 'plain' } });
  for (const wanted of ['0-', 'two', '3-2', '-1', '1,2']) {
    await assert.rejects(readText(folder, 'a.txt', 0, wanted), { code: 'BAD_PAGES' }, wanted);
  }
  await assert.rejects(readText(folder, 'a.txt', 0, '9'), { code: 'NO_PAGES' });
  await assert.rejects(readText(folder, 'b.txt', 0, '1'), { code: 'NO_PAGES' });
});

// The same numbers every run, so a failure can be repeated.
function random(seed) {
  let state = seed;
  return below => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state / 2 ** 32 * below);
  };
}
const WORDS = ['alpha', 'beta', 'gamma', 'delta', 'sigma', 'omega', 'kappa', 'theta'];

test('rule: search finds a file exactly when one of the words is in it', async () => {
  const next = random(7);
  for (let round = 0; round < 40; round += 1) {
    await rm(join(root, 'Random_1'), { recursive: true, force: true });
    const texts = Object.fromEntries([...Array(1 + next(6))].map((_, i) =>
      [`f${i}.txt`, pages([...Array(1 + next(4))].map(() => [...Array(next(5))].map(() => WORDS[next(8)]).join(' ')))]));
    await module('Random_1', { files: texts });
    const query = [WORDS[next(8)], WORDS[next(8)]];
    const found = [...(await search({ query: query.join(' '), limit: 20 }, root)).matchAll(/file "(.*?)"/g)]
      .map(match => match[1]).sort();
    const expected = Object.keys(texts).filter(name => query.some(word => texts[name].includes(word))).sort();
    assert.deepEqual(found, expected, `round ${round}: ${query}`);
  }
});

test('rule: the parts of a long file, joined, are the file', async () => {
  const next = random(11);
  for (let round = 0; round < 20; round += 1) {
    const whole = [...Array(next(100_000))].map(() => 'abc \n'[next(5)]).join('').trim() || 'x';
    const folder = await module(`Long${round}_${round}`, { files: { 'a.txt': whole } });
    let joined = '';
    for (let offset = 0; offset !== null;) {
      const part = (await readText(folder, 'a.txt', offset)).slice('# a.txt\n\n'.length);
      const more = /\n\n\[\d+ characters more: ask again with offset (\d+)\]$/.exec(part);
      joined += more ? part.slice(0, more.index) : part;
      offset = more ? Number(more[1]) : null;
    }
    assert.equal(joined, whole, `round ${round}`);
  }
});

test('rule: pages a to b are exactly those pages', async () => {
  const next = random(13);
  for (let round = 0; round < 40; round += 1) {
    const texts = [...Array(1 + next(12))].map((_, i) => `text${i + 1}.`);
    const folder = await module('Pages_1', { files: { 'a.txt': `${pages(texts)}${' '.repeat(round)}` } });
    const from = 1 + next(texts.length);
    const to = from + next(texts.length - from + 1);
    const got = [...(await readText(folder, 'a.txt', 0, `${from}-${to}`)).matchAll(/text(\d+)\./g)].map(m => Number(m[1]));
    assert.deepEqual(got, [...Array(to - from + 1)].map((_, i) => from + i), `round ${round}`);
  }
});

test('kept text is not listed as a file', async () => {
  const folder = await module('Maths_1', { files: { 'a.txt': 'words' } });
  await search({ query: 'words' }, root);
  assert.ok((await readdir(join(folder, 'files'))).includes('.text'));
  assert.doesNotMatch(await readBrief('maths', undefined, 0, root), /\.text/);
});

test('the quote is the place where the words are together', async () => {
  await module('Maths_1', { files: { 'notes.txt': `graph first ${'filler '.repeat(200)}a graph colouring proof ${'filler '.repeat(200)}colouring last` } });
  assert.match(await search({ query: 'graph colouring' }, root), /a graph colouring proof/);
});

test('modules that share a code are told apart in the answers', async () => {
  for (const name of ['UCS1001-Writing-BAC_1', 'UCS1001-Writing-S62_2', 'INF1104-Maths_3']) {
    await module(name, { announcements: [news('Room', 'essay room')] });
  }
  const text = await search({ query: 'essay' }, root);
  for (const label of ['UCS1001 Writing BAC |', 'UCS1001 Writing S62 |', 'INF1104 |']) assert.ok(text.includes(`- ${label}`), label);
});
