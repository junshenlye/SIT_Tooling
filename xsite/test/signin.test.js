// Real Chrome, fake SIT: every request is answered locally, with made-up credentials.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createAutoSignIn } from '../core/autosignin.js';
import { LOGIN_HOST, ORIGIN } from '../core/config.js';
import { isCurrent } from '../core/modules.js';
import { check, download, launchBrowser, login, modules } from '../core/session.js';

let directory;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'sit-xsite-'));
  await writeFile(join(directory, '.env'),
    "SIT_USERNAME=student@example.test\nSIT_PASSWORD='test-only-password'\n", { mode: 0o600 });
});
after(() => rm(directory, { recursive: true, force: true }));

const ADFS = `https://${LOGIN_HOST}/adfs/ls/`;
const passwordForm = error => `<form method="post" action="${ADFS}">${error}
  <input type="hidden" name="step" value="password">
  <input id="userNameInput" name="u" type="text"><input id="passwordInput" name="p" type="password">
  <button id="submitButton">Sign in</button></form>`;
const codeForm = error => `<p id="errorText">${error}</p><p>Enter the code from your app</p>
  <form method="post" action="${ADFS}"><input type="hidden" name="step" value="code">
  <input id="code" name="c" type="text" value=""><input type="submit" value="Verify"></form>`;
const home = `<script>location.replace('${ORIGIN}/d2l/home')</script>`;

// `second` is what SIT does after a good password; `xsite` and `sso` are which cookies still count.
const course = (Id, Name, access = {}) =>
  ({ OrgUnit: { Id, Name, Code: `M${Id}` }, Access: { IsActive: true, CanAccess: true, ...access } });
const PAGES = {
  '': { PagingInfo: { HasMoreItems: true, Bookmark: '1' }, Items: [course(1, 'Networks')] },
  1: { PagingInfo: { HasMoreItems: false, Bookmark: '2' },
    Items: [course(2, 'Old module', { EndDate: '2020-01-01T00:00:00.000Z' })] },
};

function fakeSit({ password = 'ok', second = 'code', xsite = false, sso = false, broken = false } = {}) {
  const sent = { passwords: 0, codes: [] };
  const signedIn = new Set(xsite ? ['xsite'] : []);
  const launch = async () => {
    const context = await launchBrowser();
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const html = body => route.fulfill({ contentType: 'text/html', body });
      const enter = async () => {
        signedIn.add('xsite');
        await context.addCookies([
          { name: 'd2lSessionVal', value: 'x', domain: new URL(ORIGIN).hostname, path: '/', secure: true },
          { name: 'MSISAuth', value: 'y', domain: LOGIN_HOST, path: '/', secure: true },
          { name: 'other', value: 'z', domain: 'elsewhere.example.test', path: '/', secure: true },
        ]);
        return html(home);
      };
      if (url.origin === ORIGIN) {
        if (url.pathname === '/d2l/home') {
          return html(signedIn.has('xsite') ? 'Home' : `<script>location.replace('/d2l/login')</script>`);
        }
        if (url.pathname === '/d2l/login') return html('Sign in to xSiTe');
        if (url.pathname.endsWith('/myenrollments/')) {
          const bookmark = url.searchParams.get('bookmark') ?? '';
          if (broken && bookmark) return route.fulfill({ status: 500, body: '' });
          return route.fulfill({ contentType: 'application/json', body: JSON.stringify(PAGES[bookmark]) });
        }
        const json = body => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
        if (url.pathname.endsWith('/api/versions/')) return json([{ ProductCode: 'le', LatestVersion: '1.90' }]);
        if (url.pathname.endsWith('/content/toc')) {
          return json({ Modules: [{ Title: 'Week 1', Topics: [
            { TopicId: 9, Title: 'Slides', TypeIdentifier: 'File', Url: '/a.pdf', LastModifiedDate: 'x' },
            { TopicId: 10, Title: 'Lecture', TypeIdentifier: 'File', Url: '/a.mp4' }] }] });
        }
        if (url.pathname.endsWith('/topics/9/file')) {
          return route.fulfill({ contentType: 'application/pdf', body: Buffer.from([37, 80, 68, 70, 0, 255]),
            headers: { 'content-disposition': "attachment; filename*=UTF-8''..%2FWeek%201.pdf" } });
        }
        if (url.pathname.startsWith('/d2l/api/')) return route.fulfill({ status: 200, body: '{}' });
        return html(`<script>location.replace('${ADFS}')</script>`);
      }
      if (request.method() !== 'POST') return sso ? enter() : html(passwordForm(''));
      const form = new URLSearchParams(request.postData());
      if (form.get('step') === 'password') {
        sent.passwords += 1;
        if (password !== 'ok') return html(passwordForm('<span id="errorText">Incorrect password</span>'));
        if (second === 'code') return html(codeForm(''));
        if (second === 'unknown') return html('<p>Choose how to verify</p><a href="#">Text me</a>');
        return enter(); // approved on the phone
      }
      sent.codes.push(form.get('c'));
      return form.get('c') === '123456' ? enter() : html(codeForm('Wrong code'));
    });
    return context;
  };
  return { launch, sent };
}

let files = 0;
const paths = () => {
  files += 1;
  return {
    envFile: join(directory, '.env'),
    sessionFile: join(directory, `session${files}.json`),
    blockFile: join(directory, `block${files}.json`),
  };
};
const limits = { timeout: 3000, stepTimeout: 3000 };
const exists = file => stat(file).then(() => true, () => false);

test('asks for the code once, then keeps only SIT cookies in an owner-only file', async () => {
  const sit = fakeSit();
  const where = paths();
  let asked = 0;
  const result = await login({ ...where, ...limits, launch: sit.launch,
    askCode: async () => { asked += 1; return ' 123456 '; } });
  assert.deepEqual(result, { data: true });
  assert.equal(asked, 1);
  assert.deepEqual(sit.sent, { passwords: 1, codes: ['123456'] });
  const saved = await readFile(where.sessionFile, 'utf8');
  assert.deepEqual(JSON.parse(saved).cookies.map(cookie => cookie.name).sort(), ['MSISAuth', 'd2lSessionVal']);
  assert.doesNotMatch(saved, /test-only-password|123456/);
  if (process.platform !== 'win32') assert.equal((await stat(where.sessionFile)).mode & 0o777, 0o600);
  assert.equal(await exists(where.blockFile), false);
});

test('a step with nothing to type waits for the approval', async () => {
  const sit = fakeSit({ second: 'none' });
  await login({ ...paths(), ...limits, launch: sit.launch, askCode: () => assert.fail('no code wanted') });
  assert.equal(sit.sent.passwords, 1);
});

test('a rejected password blocks, and is never sent again', async () => {
  const where = paths();
  const first = fakeSit({ password: 'wrong' });
  await assert.rejects(login({ ...where, ...limits, launch: first.launch }), { code: 'LOGIN_BLOCKED' });
  const second = fakeSit();
  await assert.rejects(login({ ...where, ...limits, launch: second.launch }), { code: 'LOGIN_BLOCKED' });
  assert.equal(first.sent.passwords, 1);
  assert.equal(second.sent.passwords, 0);
});

test('a wrong code is sent once and does not block the next attempt', async () => {
  const sit = fakeSit();
  const where = paths();
  await assert.rejects(login({ ...where, ...limits, launch: sit.launch, askCode: async () => '000000' }),
    { code: 'CODE_REJECTED', message: /Wrong code/ });
  assert.deepEqual(sit.sent.codes, ['000000']);
  assert.equal(await exists(where.blockFile), false);
  assert.equal(await exists(where.sessionFile), false);
});

test('an unknown step is described without what was typed', async () => {
  const where = paths();
  await assert.rejects(login({ ...where, ...limits, launch: fakeSit({ second: 'unknown' }).launch }), error => {
    assert.equal(error.code, 'UNKNOWN_STEP');
    assert.match(error.message, /Choose how to verify[\s\S]*Text me/);
    assert.doesNotMatch(error.message, /student@example|test-only-password/);
    return true;
  });
  assert.equal(await exists(where.blockFile), false);
});

async function savedSession() {
  const where = paths();
  await login({ ...where, ...limits, launch: fakeSit({ second: 'none' }).launch });
  return where;
}

for (const [state, cookies] of [['active', { xsite: true }], ['renewed', { sso: true }], ['expired', {}]]) {
  test(`status says ${state} without sending the password`, async () => {
    const where = await savedSession();
    const sit = fakeSit(cookies);
    const result = await check({ ...where, launch: sit.launch, renewMs: 3000 });
    assert.equal(result.state, state);
    assert.equal(sit.sent.passwords, 0);
    assert.ok(result.signedInAt);
  });
}

test('status with nothing saved opens no browser', async () => {
  assert.deepEqual(await check({ ...paths(), launch: () => assert.fail('no browser') }), { state: 'none' });
});

test('lists modules from every page and marks which are current', async () => {
  const where = await savedSession();
  const list = await modules({ ...where, launch: fakeSit({ xsite: true }).launch });
  assert.deepEqual(list.map(module => module.name), ['Networks', 'Old module']);
  assert.deepEqual(list.filter(module => isCurrent(module)).map(module => module.name), ['Networks']);
});

test('a failed page gives an error, not a partial list', async () => {
  const where = await savedSession();
  await assert.rejects(modules({ ...where, launch: fakeSit({ xsite: true, broken: true }).launch }),
    { code: 'UNEXPECTED_RESPONSE' });
});

test('an expired session asks for login and sends no password', async () => {
  const where = await savedSession();
  const sit = fakeSit();
  await assert.rejects(modules({ ...where, launch: sit.launch, renewMs: 3000 }), { code: 'LOGIN_REQUIRED' });
  assert.equal(sit.sent.passwords, 0);
});

test('downloads each file once, byte for byte, under a safe name', async () => {
  const where = await savedSession();
  const snapshotDir = join(directory, 'downloads');
  const run = () => download({ ...where, snapshotDir, match: 'netw', launch: fakeSit({ xsite: true }).launch });
  const [first] = await run();
  assert.deepEqual([first.added, first.kept, first.failed], [1, 0, []]);
  const saved = await readFile(join(snapshotDir, 'Networks_1', 'files', 'Week 1.pdf'));
  assert.deepEqual([...saved], [37, 80, 68, 70, 0, 255]);
  const [second] = await run();
  assert.deepEqual([second.added, second.kept], [0, 1]);
});

for (const [second, outcome] of [['code', 'WAITING_FOR_CODE'], ['unknown', 'LOGIN_REQUIRED']]) {
  test(`automatic sign-in stops at a ${second} step, types nothing more and does not block /signin`, async () => {
    const where = paths();
    const sit = fakeSit({ second });
    const auto = createAutoSignIn({ file: join(directory, `auto-${second}.json`),
      login: options => login({ ...where, ...options, ...limits, launch: sit.launch }) });
    await assert.rejects(auto.signIn(1), { code: outcome });
    await assert.rejects(auto.signIn(1), { code: outcome });
    assert.deepEqual(sit.sent, { passwords: 1, codes: [] });
    assert.equal(await exists(where.blockFile), false);
    assert.equal(await exists(where.sessionFile), false);
    assert.equal((await auto.notice()).signIn, true);
  });
}
