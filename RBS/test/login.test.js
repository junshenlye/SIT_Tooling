// Real Chrome, fake SIT: every request is answered locally, with made-up credentials.
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { LOGIN_HOST, ORIGIN } from '../shared/config.js';
import { autoSignIn, loadCredentials } from '../core/login.js';
import { launchContext } from '../core/session.js';

const contexts = [];
let directory;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'sit-login-'));
});
after(async () => {
  await Promise.all(contexts.map(context => context.close()));
  await rm(directory, { recursive: true, force: true });
});

const credentials = { username: 'student@example.test', password: 'test-only-password' };
const form = (action, extra = '') => `<form method="post" action="${action}">${extra}
  <input id="userNameInput" name="u"><input id="passwordInput" name="p" type="password">
  <button id="submitButton">Sign in</button></form>`;

async function fakeSit(outcome) {
  const context = await launchContext();
  contexts.push(context);
  const submissions = [];
  const login = `https://${LOGIN_HOST}/adfs/ls/`;
  await context.route('**/*', route => {
    const request = route.request();
    const html = body => route.fulfill({ contentType: 'text/html', body });
    if (request.url().startsWith(ORIGIN)) return html(request.url().endsWith('/done') ?
      'signed in' : `<script>location.replace('${login}')</script>`);
    if (request.method() !== 'POST') return html(form(login));
    submissions.push(request.postData());
    if (outcome === 'success') return html(`<script>location.replace('${ORIGIN}/done')</script>`);
    if (outcome === 'rejected') return html(form(login, '<span id="errorText">Incorrect password</span>'));
    return html('Enter the code sent to your phone');
  });
  return { page: await context.newPage(), submissions };
}

const signedIn = async () => true;

test('submits once and leaves no block after success', async () => {
  const file = join(directory, 'ok.json');
  const { page, submissions } = await fakeSit('success');
  await autoSignIn(page, credentials, signedIn, { file });
  assert.equal(submissions.length, 1);
  assert.match(submissions[0], /test-only-password/);
  await autoSignIn((await fakeSit('success')).page, credentials, signedIn, { file });
});

for (const [outcome, message] of [['rejected', /rejected/], ['mfa', /MFA/]]) {
  test(`${outcome}: blocks, and a second run never sends the password`, async () => {
    const file = join(directory, `${outcome}.json`);
    const first = await fakeSit(outcome);
    await assert.rejects(autoSignIn(first.page, credentials, signedIn, { file, timeout: 3000 }),
      { code: 'LOGIN_BLOCKED', message });
    const second = await fakeSit('success');
    await assert.rejects(autoSignIn(second.page, credentials, signedIn, { file }), { code: 'LOGIN_BLOCKED' });
    assert.equal(first.submissions.length, 1);
    assert.equal(second.submissions.length, 0);
  });
}

test('reads quoted passwords and refuses a file others can read', async () => {
  const file = join(directory, '.env');
  await writeFile(file, "SIT_USERNAME=a@example.test\nSIT_PASSWORD='p#ss word'\n", { mode: 0o600 });
  assert.deepEqual(await loadCredentials(file), { username: 'a@example.test', password: 'p#ss word' });
  assert.equal(process.env.SIT_PASSWORD, undefined);
  if (process.platform !== 'win32') {
    await chmod(file, 0o644);
    await assert.rejects(loadCredentials(file), { code: 'BAD_ENV_FILE' });
  }
});

test('an exposed settings file is named in the error', { skip: process.platform === 'win32' }, async t => {
  const { chmod, mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { readEnvFile } = await import('../shared/env.js');
  const directory = await mkdtemp(join(tmpdir(), 'sit-rbs-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'telegram.env');
  await writeFile(file, 'A=1');
  await chmod(file, 0o644);
  await assert.rejects(readEnvFile(file), error => error.message.includes(`chmod 600 "${file}"`));
});
