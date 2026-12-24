// Automatic sign-in: when it may use the password, and what the owner and the caller hear. All fakes.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createClient } from '../client/index.js';
import { createAutoSignIn } from '../core/autosignin.js';
import { XsiteError } from '../core/config.js';
import { createHttpServer } from '../server/http.js';
import { createService } from '../server/service.js';
import { createBot } from '../telegram/bot.js';

const MINUTE = 60_000;
let directory;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'sit-auto-'));
  await writeFile(join(directory, 'on.env'), 'XSITE_AUTO_SIGNIN=1\n');
  await writeFile(join(directory, 'off.env'), 'SIT_USERNAME=student@example.test\n');
});
after(() => rm(directory, { recursive: true, force: true }));

let files = 0;
// A fake xSiTe whose session has expired, and a fake sign-in that ends however `sit.answer` says.
function setup({ flag = 'on.env' } = {}) {
  const sit = { session: 1, expired: true, attempts: 0, answer: null, ran: [], clock: 1_000_000 };
  const signedIn = () => { sit.session += 1; sit.expired = false; };
  const task = (name, result) => async () => {
    if (sit.expired) {
      const error = new XsiteError('LOGIN_REQUIRED', 'Not signed in to xSiTe.');
      error.expired = { signedInAt: sit.session };
      throw error;
    }
    sit.ran.push(name);
    return result;
  };
  const xsite = {
    download: task('download', []),
    snapshot: task('snapshot'),
    allForums: task('forums', { failed: [] }),
    reply: task('reply', {}),
    check: async () => ({ state: sit.expired ? 'expired' : 'active', signedInAt: sit.session }),
    login: async () => signedIn(),
  };
  const file = join(directory, `state${files += 1}.json`);
  const make = () => createAutoSignIn({ file, envFile: join(directory, flag), now: () => sit.clock,
    login: async options => {
      sit.attempts += 1;
      await new Promise(resolve => setTimeout(resolve, 5));
      if (sit.answer === 'code') return options.askCode();
      if (sit.answer) throw new XsiteError(sit.answer, 'made up');
      signedIn();
    } });
  const auto = make();
  return { sit, auto, make, file, service: createService({ xsite, auto, patience: 2000, root: join(directory, 'snapshot') }) };
}
const get = service => service.download({ module: 'networks' });

test('with the flag off nothing changes and the password is never used', async () => {
  const { sit, service } = setup({ flag: 'off.env' });
  await assert.rejects(get(service), { code: 'LOGIN_REQUIRED', message: 'Not signed in to xSiTe.' });
  assert.equal((await service.status()).state, 'expired');
  assert.equal(sit.attempts, 0);
  assert.equal(await service.notice({}), null);
});

test('an expired session is signed in again and the operation goes on', async () => {
  const { sit, service } = setup();
  assert.deepEqual(await get(service), []);
  assert.deepEqual([sit.attempts, sit.ran], [1, ['download']]);
  assert.equal(await service.notice({}), null);
});

test('a refresh signs in, and a status check only looks', async () => {
  const first = setup();
  assert.equal((await first.service.refresh()).state, 'done');
  assert.deepEqual(first.sit.ran, ['snapshot', 'forums', 'download']);
  const second = setup();
  const { state, auto } = await second.service.status();
  assert.deepEqual([state, auto, second.sit.attempts], ['expired', true, 0]);
  await second.service.activity().catch(() => {});
  await second.service.health();
  assert.equal(second.sit.attempts, 0); // Reading what is saved does not either.
});

test('no saved session, for example after logout, is left alone', async () => {
  const { auto } = setup();
  const xsite = { download: async () => { throw new XsiteError('LOGIN_REQUIRED', 'none'); } };
  await assert.rejects(get(createService({ xsite, root: join(directory, 'snapshot'),
    auto: { ...auto, signIn: () => assert.fail('no attempt') } })),
    { code: 'LOGIN_REQUIRED' });
});

test('when SIT wants a code: one attempt, one message, and every caller is told to wait', async () => {
  const { sit, service, make } = setup();
  sit.answer = 'code';
  await assert.rejects(get(service), { code: 'WAITING_FOR_CODE', message: /Waiting for your code on Telegram/ });
  const notice = await service.notice({});
  assert.match(notice.text, /Authenticator code/);
  assert.equal(notice.signIn, true);
  assert.equal(await service.notice({ seen: notice.id }), null);

  sit.clock += 48 * 60 * MINUTE; // Time alone does not earn another attempt.
  await assert.rejects(get(service), { code: 'WAITING_FOR_CODE' });
  assert.match((await service.status()).message, /Waiting for your code/);
  assert.equal((await service.refresh()).error, 'WAITING_FOR_CODE');
  await assert.rejects(make().signIn(sit.session), { code: 'WAITING_FOR_CODE' }); // Nor does a restart.
  assert.equal(sit.attempts, 1);
  assert.equal(await service.notice({}), null);
});

test('signing in yourself clears the message, and a later expiry gets its own attempt', async () => {
  const { sit, service } = setup();
  sit.answer = 'code';
  await assert.rejects(get(service), { code: 'WAITING_FOR_CODE' });
  assert.deepEqual(await service.login(), { state: 'signed_in' });
  assert.equal(await service.notice({}), null);
  assert.deepEqual(await get(service), []);
  Object.assign(sit, { expired: true, answer: null, clock: sit.clock + 31 * MINUTE });
  assert.deepEqual(await get(service), []);
  assert.equal(sit.attempts, 2);
});

test('a rejected password stops it for that session', async () => {
  const { sit, service } = setup();
  sit.answer = 'LOGIN_BLOCKED';
  await assert.rejects(get(service), { code: 'LOGIN_BLOCKED' });
  const notice = await service.notice({});
  assert.match(notice.text, /sign-in is blocked/);
  assert.equal(notice.signIn, false);
  sit.clock += 48 * 60 * MINUTE;
  await assert.rejects(get(service), { code: 'LOGIN_BLOCKED' });
  assert.equal(sit.attempts, 1);
});

for (const code of ['LOGIN_FAILED', 'UNKNOWN_STEP', 'NOT_CONFIGURED']) {
  test(`${code} waits for the owner, and its own message is not passed on`, async () => {
    const { sit, service } = setup();
    sit.answer = code;
    await assert.rejects(get(service), error => error.code === 'LOGIN_REQUIRED' && !/made up/.test(error.message));
    assert.doesNotMatch((await service.notice({})).text, /made up/);
    sit.clock += 48 * 60 * MINUTE;
    await assert.rejects(get(service), { code: 'LOGIN_REQUIRED' });
    assert.equal(sit.attempts, 1);
  });
}

test('SIT being unreachable sends no message and is tried again only after 15 minutes', async () => {
  const { sit, service } = setup();
  sit.answer = 'PORTAL_UNAVAILABLE';
  await assert.rejects(get(service), { code: 'PORTAL_UNAVAILABLE' });
  assert.equal(await service.notice({}), null);
  sit.clock += 14 * MINUTE;
  await assert.rejects(get(service), { code: 'PORTAL_UNAVAILABLE' });
  assert.equal(sit.attempts, 1);
  Object.assign(sit, { answer: null, clock: sit.clock + 2 * MINUTE });
  assert.deepEqual(await get(service), []);
  assert.equal(sit.attempts, 2);
});

test('a session that expires again at once waits half an hour for the next attempt', async () => {
  const { sit, service } = setup();
  await get(service);
  Object.assign(sit, { expired: true, clock: sit.clock + 29 * MINUTE });
  await assert.rejects(get(service), { code: 'LOGIN_REQUIRED', message: /soon after/ });
  assert.equal(sit.attempts, 1);
  sit.clock += 2 * MINUTE;
  await get(service);
  assert.equal(sit.attempts, 2);
});

test('calls that arrive together share one attempt', async () => {
  const { sit, service } = setup();
  sit.answer = 'code';
  const results = await Promise.allSettled([get(service), get(service), service.refresh(), service.status(), get(service)]);
  assert.equal(sit.attempts, 1);
  assert.deepEqual(results.filter(result => result.status === 'rejected').map(result => result.reason.code),
    ['WAITING_FOR_CODE', 'WAITING_FOR_CODE', 'BUSY']); // The last came while the refresh was under way.

  const direct = setup();
  direct.sit.answer = 'code';
  await Promise.allSettled([direct.auto.signIn(1), direct.auto.signIn(1), direct.auto.signIn(1)]);
  assert.equal(direct.sit.attempts, 1);
});

test('an attempt that never finished is not repeated', async () => {
  const { sit, file, service } = setup();
  await writeFile(file, JSON.stringify({ session: 1, at: 0, outcome: 'person' }));
  await assert.rejects(get(service), { code: 'LOGIN_REQUIRED' });
  assert.equal(sit.attempts, 0);
});

test('an unreadable state file means no attempt', async () => {
  const { sit, file, service } = setup();
  await writeFile(file, '{');
  await assert.rejects(get(service), { code: 'LOGIN_REQUIRED', message: /unreadable/ });
  assert.equal(sit.attempts, 0);
});

test('only the owner token can read or clear the message', async t => {
  const { sit, service } = setup();
  sit.answer = 'code';
  await assert.rejects(get(service));
  const server = createHttpServer({ service, token: 't'.repeat(32), ownerToken: 'o'.repeat(32) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  await assert.rejects(createClient({ url, token: 't'.repeat(32) }).notice({}), { code: 'OWNER_ONLY' });
  const owner = createClient({ url, token: 't'.repeat(32), ownerToken: 'o'.repeat(32) });
  assert.match((await owner.notice({})).text, /Authenticator code/);
});

test('the bot sends a waiting message once, with the Sign in button, even if clearing it fails', async () => {
  const sent = [];
  let ackFails = true;
  let waiting = { id: 'n1', text: 'SIT wants a code', signIn: true };
  const xsite = { notice: async ({ seen }) => {
    if (!seen) return waiting;
    if (ackFails) throw new XsiteError('SERVER_UNREACHABLE', 'down');
    waiting = null;
    return null;
  } };
  const bot = createBot({ telegram: async (_, body) => { sent.push(body); }, xsite, userId: 1 });
  await assert.rejects(bot.notices(1));
  ackFails = false;
  await bot.notices(1);
  await bot.notices(1);
  assert.equal(waiting, null);
  assert.deepEqual(sent, [{ chat_id: 1, text: 'SIT wants a code',
    reply_markup: { inline_keyboard: [[{ text: 'Sign in', callback_data: 'signin' }]] } }]);
});

test('a sign-in that worked is not held against the next one, even when sessions carry no date', async () => {
  const { sit, auto } = setup();
  await auto.signIn();
  sit.clock += 31 * MINUTE;
  await auto.signIn();
  assert.equal(sit.attempts, 2);
  assert.equal(await auto.stuck(), null);
});
