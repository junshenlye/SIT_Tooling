import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bookingPath, portalUrl, TaskError } from '../src/config.mjs';
import { createSessionManager, sessionRequest } from '../src/session.mjs';

const booking = portalUrl(bookingPath);
const sso = 'https://login.microsoftonline.com/';
const marker = 'input[name="__RequestVerificationToken"]';

function browser(route, extraTab) {
  let closed = false;
  const tabs = [];
  const opened = [];
  const page = (url = 'about:blank') => {
    let removed = false;
    const tab = {
      url: () => url, isClosed: () => removed || closed,
      goto: async requested => {
        opened.push(requested);
        const response = route(requested);
        url = response.url;
        return { status: () => response.status ?? 200 };
      },
      locator: selector => ({
        first: () => ({ isVisible: async () => false }),
        count: async () => Number(selector === marker && url === booking),
      }),
      close: async () => { removed = true; },
      bringToFront: async () => {},
    };
    tabs.push(tab);
    return tab;
  };
  page();
  if (extraTab) page(extraTab);
  return { opened, get closed() { return closed; }, pages: () => tabs.filter(tab => !tab.isClosed()),
    newPage: async () => page(), once() {}, close: async () => { closed = true; },
    request: { get: async url => ({ status: () => route(url).status ?? 200, dispose: async () => {} }) } };
}

function setup(saved, ...contexts) {
  const launches = [];
  const manager = createSessionManager({ bundles: { load: async () => null, save: async () => {} }, saved: async () => saved, settings: () => ({}),
    open: async headless => { launches.push(headless); return contexts.shift(); } });
  return { manager, launches };
}

test('first room request uses the protected tab returned by MFA without restarting Chrome', async () => {
  const context = browser(() => ({ url: sso }), booking);
  const { manager, launches } = setup(false, context);
  const progress = [];
  const result = await sessionRequest.run({ progress: message => progress.push(message) }, () =>
    manager.run(async page => { assert.equal(context.closed, false); return page.url(); }));
  assert.equal(result, booking);
  assert.equal(progress.length, 2);
  assert.deepEqual(launches, [false]);
  assert.ok(context.closed);
});

test('an expired profile resumes the same task on a verified booking page when the login tab stays at SSO', async () => {
  const stale = browser(() => ({ url: sso }));
  const fresh = browser(url => ({ url: url === booking ? booking : sso }));
  const { manager, launches } = setup(true, stale, fresh);
  const result = await manager.run(async page => {
    assert.ok(stale.closed);
    assert.equal(fresh.closed, false);
    return { room: 'DR09', page: page.url() };
  });
  assert.deepEqual(result, { room: 'DR09', page: booking });
  assert.deepEqual(launches, [true, false]);
  assert.deepEqual(fresh.opened, [portalUrl('/'), booking]);
});

test('reuses a valid saved profile headlessly and keeps the same browser for the next MCP read', async () => {
  const context = browser(url => ({ url }));
  const { manager, launches } = setup(true, context);
  manager.keepWarm();
  try {
    const first = await manager.run(async page => page);
    assert.equal(await manager.run(async page => page), first);
    assert.deepEqual(launches, [true]);
  } finally { await manager.close(); }
});

test('status never opens a sign-in window and a portal outage does not trigger MFA', async () => {
  const empty = setup(false);
  assert.equal((await empty.manager.status()).status, 'not_configured');
  assert.deepEqual(empty.launches, []);
  const outage = setup(true, browser(url => ({ url, status: 503 })));
  await assert.rejects(outage.manager.run(() => assert.fail()), { code: 'PORTAL_UNAVAILABLE' });
  assert.deepEqual(outage.launches, [true]);
});

test('cancellation during sign-in releases the profile and skips the room query', async () => {
  const context = browser(() => ({ url: sso }));
  const { manager } = setup(false, context);
  const controller = new AbortController();
  await assert.rejects(sessionRequest.run({ signal: controller.signal, progress: () => controller.abort() },
    () => manager.run(() => assert.fail())), { code: 'REQUEST_CANCELLED' });
  assert.ok(context.closed);
});

test('expiry during a read gets one interactive recovery even if the second read fails', async () => {
  const a = browser(url => ({ url }));
  const b = browser(() => ({ url: sso }), booking);
  const { manager, launches } = setup(true, a, b);
  let attempts = 0;
  await assert.rejects(manager.run(async () => {
    attempts++;
    throw new TaskError('LOGIN_REQUIRED', 'Session expired');
  }), { code: 'LOGIN_REQUIRED' });
  assert.equal(attempts, 2);
  assert.deepEqual(launches, [true, false]);
});

test('a new manager restores a saved bundle before asking for MFA, with or without an existing profile', async () => {
  for (const hasProfile of [true, false]) {
    let restored = false;
    let writes = 0;
    const context = browser(url => ({ url: restored ? url : sso }));
    const cookies = [{ expires: -1 }];
    context.addCookies = async value => { assert.deepEqual(value, cookies); restored = true; };
    const manager = createSessionManager({
      open: async headless => { assert.equal(headless, true); return context; },
      saved: async () => hasProfile, settings: () => ({}),
      bundles: { load: async () => ({ cookies, expiresAt: 42 }), save: async (ctx, exp) => {
        assert.equal(ctx, context); assert.equal(exp, 42); writes++;
      } },
    });
    assert.equal(await manager.run(page => page.url()), booking);
    assert.equal(writes, 1);
  }
});

test('a rejected bundle falls through to one interactive login and replaces the bundle', async () => {
  const cold = browser(() => ({ url: sso }));
  cold.addCookies = async () => {};
  const interactive = browser(() => ({ url: sso }), booking);
  const launches = [];
  const writes = [];
  const manager = createSessionManager({ open: async headless => {
    launches.push(headless); return headless ? cold : interactive;
  }, saved: async () => false, settings: () => ({}), bundles: {
    load: async () => ({ cookies: [{ expires: -1 }], expiresAt: 42 }),
    save: async (ctx, expiry) => writes.push([ctx, expiry]),
  } });
  assert.equal(await manager.run(page => page.url()), booking);
  assert.deepEqual(launches, [true, false]);
  assert.deepEqual(writes, [[interactive, undefined]]);
});

test('one room call signs in, saves before the search, and retains the bundle if the search fails', async () => {
  const events = [];
  let bundle;
  const manager = createSessionManager({
    saved: async () => false, settings: () => ({}),
    open: async headless => {
      events.push(headless ? 'headless' : 'sign-in');
      const context = browser(url => ({ url: headless ? url : sso }), headless ? undefined : booking);
      context.addCookies = async () => { events.push('restore'); };
      return context;
    },
    bundles: {
      load: async () => bundle,
      save: async () => { events.push('save'); bundle = { cookies: [{ expires: -1 }] }; },
    },
  });
  await assert.rejects(manager.run(() => {
    events.push('search');
    throw new TaskError('PORTAL_UNAVAILABLE', 'The schedule timed out.');
  }), { code: 'PORTAL_UNAVAILABLE' });
  assert.deepEqual(events, ['sign-in', 'save', 'search']);
  events.length = 0;
  assert.equal(await manager.run(() => { events.push('search'); return 'room picker'; }), 'room picker');
  assert.deepEqual(events, ['headless', 'restore', 'save', 'search']);
});
