// Which sign-in blocks a working session lifts, and how long sign-in is given. Fake SIT only.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { autoSignIn } from '../core/login.js';
import { createSession } from '../core/session.js';
import { LOGIN_HOST, ORIGIN } from '../shared/config.js';
import { fakeSit } from './helpers/fake-sit.js';

const sit = fakeSit();
const credentials = { username: 'student@example.test', password: 'test-only-password' };
let directory;
let blockFile;
let session;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'sit-block-'));
  blockFile = join(directory, 'block.json');
  session = createSession({ prepare: sit.prepare, sessionFile: join(directory, 'session.json'), blockFile,
    credentials: async () => credentials });
  await session.run(async () => {});
});
after(async () => {
  await session.close();
  await rm(directory, { recursive: true, force: true });
});

const blocked = reason => writeFile(blockFile, JSON.stringify({ reason, at: Date.now() }));
const left = () => readFile(blockFile, 'utf8').catch(() => null);

test('a session seen working lifts a doubtful block, without the password', async () => {
  for (const reason of ['mfa', 'unclear']) {
    await blocked(reason);
    await session.run(async () => {}, { allowLogin: false });
    assert.equal(await left(), null, reason);
  }
  assert.equal(sit.state.passwords, 1);
});

test('a rejected password and an unreadable block stay', async () => {
  await blocked('rejected');
  await session.run(async () => {});
  assert.match(await left(), /rejected/);
  await writeFile(blockFile, 'not json');
  await session.run(async () => {});
  assert.equal(await left(), 'not json');
});

test('while signed out every block stays, and no password is sent', async () => {
  sit.expireAll();
  for (const reason of ['mfa', 'unclear', 'rejected']) {
    await blocked(reason);
    await assert.rejects(session.run(async () => {}, { allowLogin: false }), { code: 'LOGIN_REQUIRED' });
    await assert.rejects(session.run(async () => {}), { code: 'LOGIN_BLOCKED' });
    assert.match(await left(), new RegExp(reason));
  }
  assert.equal(sit.state.passwords, 1);
  await rm(blockFile);
});

test('a sign-in that takes 40 seconds is waited for, with one password', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let filled = 0;
  let clicked;
  const element = { waitFor: async () => {}, fill: async () => { filled += 1; },
    click: async () => { clicked = Date.now(); }, innerText: async () => '' };
  const page = { goto: async () => {}, waitForLoadState: async () => {}, locator: () => element,
    url: () => clicked !== undefined && Date.now() - clicked >= 40_000 ? `${ORIGIN}/` : `https://${LOGIN_HOST}/adfs/ls/` };
  const file = join(directory, 'slow.json');
  let done = false;
  const signing = autoSignIn(page, credentials, async () => true, { file }).finally(() => { done = true; });
  signing.catch(() => {});
  while (!done) {
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(500);
  }
  await signing;
  assert.equal(filled, 2); // The name and the password, once each.
  await assert.rejects(readFile(file), { code: 'ENOENT' });
});
