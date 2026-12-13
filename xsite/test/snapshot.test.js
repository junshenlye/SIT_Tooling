import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { collect, pageGet } from '../core/collect.js';
import { writeSnapshot } from '../core/snapshot.js';

const NOW = Date.parse('2026-12-13T00:00:00Z');
let directory;
before(async () => { directory = await mkdtemp(join(tmpdir(), 'sit-snapshot-')); });
after(() => rm(directory, { recursive: true, force: true }));

// Fake xSiTe: the first entry whose key is in the path answers; a number is an error status.
function fake(changed = {}) {
  const answers = {
    '/api/versions/': [{ ProductCode: 'le', LatestVersion: '1.90' }],
    '/myItems/due/': { Objects: [{ OrgUnitId: '42', ItemId: 3, ItemName: 'Reading', DueDate: '2026-12-18T00:00:00Z' }], Next: null },
    '/updates/myUpdates/': { Objects: [{ OrgUnitId: '42', UnreadDiscussions: 3 }], Next: null },
    '/news/': [{ Id: 1, Title: 'Welcome', Body: { Text: 'Hello\nclass' }, StartDate: '2026-09-01T00:00:00Z' }],
    '/myGradeValues/': [{ GradeObjectIdentifier: '5', GradeObjectName: 'Quiz 1', DisplayedGrade: '80 %' }],
    '/mysubmissions/': [],
    '/dropbox/folders/': [{ Id: 7, Name: 'Lab 1', DueDate: '2026-12-20T15:59:00Z' }],
    'page=2': { Objects: [{ QuizId: 2, Name: 'Second quiz' }], Next: null },
    '/quizzes/': { Objects: [{ QuizId: 1, Name: 'First quiz' }], Next: '/d2l/api/more?page=2' },
    '/content/toc': { Modules: [{ Title: 'Week 1', Topics: [
      { TopicId: 9, Title: 'Slides', TypeIdentifier: 'File', Url: '/content/a.pdf' }] }] },
    ...changed,
  };
  return async path => {
    const key = Object.keys(answers).find(key => path.includes(key));
    const answer = answers[key];
    return typeof answer === 'number' ? { status: answer, body: null } : { status: 200, body: answer };
  };
}

const MODULES = [{ id: 42, name: 'Networks: Part 1' }];
const run = async (root, changed) => {
  const result = await writeSnapshot(root, await collect(fake(changed), MODULES), NOW);
  const [folder] = (await readdir(root)).filter(name => name.endsWith('_42'));
  return {
    result,
    overview: await readFile(join(root, 'overview.md'), 'utf8'),
    summary: await readFile(join(root, folder, 'summary.md'), 'utf8'),
    folder: join(root, folder),
  };
};

test('writes each module, follows pages and lists what is coming up', async () => {
  const { result, overview, summary, folder } = await run(join(directory, 'first'));
  assert.deepEqual(result, { modules: 1, changes: null, upcoming: 2, gaps: 0 });
  assert.match(overview, /20 Dec 2026.*23:59.*Lab 1/);
  assert.match(summary, /Second quiz/);
  assert.match(overview, /## Unread forum posts\n\n- Networks: Part 1: 3/);
  assert.match(summary, /Lab 1: .*not submitted/);
  assert.match(summary, /Week 1 \/ Slides \[pdf\]/);
  assert.match(summary, /> Hello\n> class/);
  if (process.platform !== 'win32') assert.equal((await stat(join(folder, 'data.json'))).mode & 0o777, 0o600);
});

test('says what is new, changed and removed', async () => {
  const root = join(directory, 'diff');
  await run(root);
  const { overview } = await run(root, {
    '/news/': [],
    '/myGradeValues/': [{ GradeObjectIdentifier: '5', GradeObjectName: 'Quiz 1', DisplayedGrade: '90 %' },
      { GradeObjectIdentifier: '6', GradeObjectName: 'Midterm', DisplayedGrade: 'A' }],
  });
  assert.match(overview, /Removed from Announcements: Welcome/);
  assert.match(overview, /Changed in Grades: Quiz 1/);
  assert.match(overview, /New in Grades: Midterm/);
});

test('a failed read keeps the old items and is reported, not shown as removed', async () => {
  const root = join(directory, 'failed');
  await run(root);
  for (let again = 0; again < 2; again += 1) {
    const { result, overview, summary } = await run(root, { '/myGradeValues/': 500 });
    assert.equal(result.changes, 0);
    assert.equal(result.gaps, 1);
    assert.match(overview, /## Incomplete[\s\S]*Grades/);
    assert.match(summary, /previous snapshot[\s\S]*Quiz 1: 80 %/);
  }
});

test('a tool the module has turned off is "not available", not "none"', async () => {
  const { result, summary } = await run(join(directory, 'off'), { '/dropbox/folders/': 403 });
  assert.equal(result.gaps, 0);
  assert.match(summary, /## Assignments\n\n_Not available in this module._/);
});

test('tries a read again once when the failure may pass, and not when refused', async () => {
  for (const [statuses, calls, last] of [[[0, 200], 2, 200], [[503, 503, 200], 2, 503], [[403, 200], 1, 403]]) {
    let count = 0;
    const page = { evaluate: async () => ({ status: statuses[count++], body: null }) };
    assert.equal((await pageGet(page, 0)('/x')).status, last);
    assert.equal(count, calls);
  }
});
