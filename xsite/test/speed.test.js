// Waiting less on SIT: the sign-in form ends the wait, and reads overlap a little. All fakes: no browser, no network.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { collect, pageGet } from '../core/collect.js';
import { LOGIN_HOST, ORIGIN } from '../core/config.js';
import { readForums } from '../core/forums.js';
import { check } from '../core/session.js';

let directory;
before(async () => { directory = await mkdtemp(join(tmpdir(), 'sit-speed-')); });
after(() => rm(directory, { recursive: true, force: true }));

// A session that has ended on xSiTe. `formMs`: when the password form shows. `homeMs`: when the chain reaches home.
async function ended({ formMs, homeMs, formHost = LOGIN_HOST, renewMs }) {
  const sessionFile = join(directory, 'session.json');
  await writeFile(sessionFile, JSON.stringify({ signedInAt: 1, cookies: [{ name: 'a', domain: 'x' }] }));
  let at = `${ORIGIN}/d2l/login`;
  let shut;
  const closed = new Promise((_, reject) => { shut = () => reject(new Error('Target page has been closed')); });
  closed.catch(() => {});
  // Ordinary timers keep the process alive while a wait is pending, as a real browser does. Closing ends them.
  const timers = new AbortController();
  const after_ = (ms, timeout, then) => Promise.race([closed,
    delay(Math.min(ms ?? Infinity, timeout), undefined, { signal: timers.signal }).then(() => {
      if (!(ms <= timeout)) throw new Error('Timeout');
      then();
    })]);
  const waits = [];
  const page = {
    goto: async (url, options) => { waits.push(options.waitUntil); return { status: () => 200 }; },
    url: () => at,
    waitForURL: (match, { timeout, waitUntil }) => {
      waits.push(waitUntil);
      return after_(homeMs, timeout, () => { at = `${ORIGIN}/d2l/home`; });
    },
    locator: selector => ({ waitFor: ({ timeout }) => {
      assert.equal(selector, '#passwordInput');
      return after_(formMs, timeout, () => { at = `https://${formHost}/adfs/ls/`; });
    } }),
    evaluate: async () => true,
  };
  const context = { addCookies: async () => {}, cookies: async () => [], newPage: async () => page,
    close: async () => { shut(); timers.abort(); } };
  const started = performance.now();
  const result = await check({ sessionFile, launch: async () => context, renewMs });
  return { state: result.state, ms: performance.now() - started, waits };
}

test('the password form on the login host ends the wait', async () => {
  const { state, ms, waits } = await ended({ formMs: 30, renewMs: 5000 });
  assert.equal(state, 'expired');
  assert.ok(ms < 1000, `${ms} ms`);
  assert.deepEqual(new Set(waits), new Set(['domcontentloaded']));
});

test('a sign-in that comes back by itself is renewed, and the form wait left behind does no harm', async () => {
  assert.equal((await ended({ homeMs: 30, renewMs: 5000 })).state, 'renewed');
  await delay(20); // An unhandled rejection would fail the test run.
});

test('with neither, or a password box elsewhere, the whole time is allowed and no more', async () => {
  for (const options of [{ renewMs: 100 }, { formMs: 10, formHost: 'elsewhere.example.test', renewMs: 100 }]) {
    const { state, ms } = await ended(options);
    assert.equal(state, 'expired');
    assert.ok(ms >= 95 && ms < 2000, `${ms} ms`);
  }
  assert.equal((await ended({ formMs: 10, formHost: 'elsewhere.example.test', homeMs: 40, renewMs: 1000 })).state,
    'renewed');
});

// Answers after `ms`, counting how many requests overlap.
function slow(answer, ms = 20) {
  const count = { now: 0, most: 0, all: 0 };
  const get = async path => {
    count.all += 1;
    count.most = Math.max(count.most, count.now += 1);
    await delay(ms);
    count.now -= 1;
    return answer(path);
  };
  return { get, count };
}
const ok = body => ({ status: 200, body });
const modules = [{ id: 1, name: 'One' }, { id: 2, name: 'Two' }];
const snapshotAnswer = path => {
  if (path.includes('/versions/')) return ok([{ ProductCode: 'le', LatestVersion: '1.90' }]);
  if (path.includes('/mysubmissions/')) return path.includes('/folders/3/') ? { status: 500, body: null } : ok([]);
  if (path.includes('/dropbox/folders/')) return ok([1, 2, 3, 4, 5, 6].map(Id => ({ Id, Name: `Lab ${Id}` })));
  if (path.includes('/content/toc')) return ok({ Modules: [] });
  return ok([]);
};

test('a snapshot keeps four requests in flight at most, in the same order, and still says what failed', async () => {
  const { get, count } = slow(snapshotAnswer);
  const started = performance.now();
  const found = await collect(get, modules);
  const ms = performance.now() - started;
  assert.equal(count.most, 4);
  assert.equal(count.all, 25);
  assert.ok(ms < 25 * 20 * 0.75, `${ms} ms`);
  assert.deepEqual(Object.keys(found[0].sections),
    ['announcements', 'grades', 'assignments', 'quizzes', 'due', 'content']);
  const { assignments } = found[1].sections;
  assert.equal(assignments.state, 'failed');
  assert.deepEqual(assignments.items.map(item => [item.id, item.submitted]),
    [[1, false], [2, false], [3, null], [4, false], [5, false], [6, false]]);
});

const forumAnswer = path => {
  if (path.endsWith('/forums/')) return ok([1, 2, 3].map(ForumId => ({ ForumId, Name: `Forum ${ForumId}` })));
  const listed = /forums\/(\d)\/topics\/$/.exec(path);
  if (listed) return ok([1, 2, 3].map(n => ({ TopicId: Number(listed[1]) * 10 + n, Name: 'Topic' })));
  return ok([]);
};

test('forums keep four requests in flight at most, with topics in the same order', async () => {
  const { get, count } = slow(forumAnswer);
  const seen = [];
  const started = performance.now();
  const data = await readForums(get, '/root', 42, done => seen.push(done));
  const ms = performance.now() - started;
  assert.equal(count.most, 4);
  assert.ok(ms < 13 * 20 * 0.75, `${ms} ms`);
  assert.deepEqual(data.topics.map(topic => topic.id), [11, 12, 13, 21, 22, 23, 31, 32, 33]);
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const broken = slow(path => path.includes('/2/topics/') ? { status: 500, body: null } : forumAnswer(path), 1);
  assert.deepEqual(await readForums(broken.get, '/root', 42), { state: 'failed', topics: [] });
});

test('a browser that closes during overlapping reads is still BROWSER_FAILED', async () => {
  const page = { isClosed: () => true, evaluate: async () => { throw new Error('closed'); } };
  const get = pageGet(page, 0);
  const versions = async path => path.includes('/versions/') ?
    ok([{ ProductCode: 'le', LatestVersion: '1.90' }]) : path.includes('OrgUnitIds') ? ok([]) : get(path);
  await assert.rejects(collect(versions, modules), { code: 'BROWSER_FAILED' });
  await assert.rejects(readForums(path => path.endsWith('/forums/') ? forumAnswer(path) : get(path), '/root', 42),
    { code: 'BROWSER_FAILED' });
  await delay(20);
});
