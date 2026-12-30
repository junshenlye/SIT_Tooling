import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { BLOCK_FILE, BOOKING_PATH, BUNDLED_BROWSER, ORIGIN, RbsError, SESSION_FILE } from '../shared/config.js';
import { autoSignIn, liftDoubt, loadCredentials } from './login.js';
import { timed } from '../shared/timing.js';

const HOST = new URL(ORIGIN).hostname;
const MAX_AGE = 24 * 60 * 60 * 1000;
const REUSE_MS = 2 * 60 * 1000; // How long a loaded booking page serves further reads.
const COOKIE = /^(?:\.AspNet\.Cookies(?:C\d+)?|ASP\.NET_SessionId|__RequestVerificationToken|AWSALB(?:CORS)?)$/;

const isRbsCookie = cookie => cookie.domain?.replace(/^\./, '') === HOST && COOKIE.test(cookie.name);

// Chrome drops session cookies when it closes, so the RBS ones are kept in an owner-only file.
// The file is not encrypted: anything running as this user can read it.
export async function saveCookies(context, signedInAt, file = SESSION_FILE) {
  const cookies = (await context.cookies(ORIGIN + BOOKING_PATH)).filter(isRbsCookie);
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify({ signedInAt, cookies }), { mode: 0o600 });
  await chmod(file, 0o600);
}

export async function loadCookies(file = SESSION_FILE, now = Date.now()) {
  try {
    const { signedInAt, cookies } = JSON.parse(await readFile(file, 'utf8'));
    if (!(now - signedInAt < MAX_AGE)) {
      await rm(file, { force: true });
      return null;
    }
    return { signedInAt, cookies: cookies.filter(isRbsCookie) };
  } catch {
    return null;
  }
}

async function onBookingPage(page) {
  const url = new URL(page.url());
  return url.origin === ORIGIN && url.pathname.toLowerCase() === BOOKING_PATH.toLowerCase() &&
    await page.locator('input[name="__RequestVerificationToken"]').count() > 0 &&
    !await page.locator('input[type=password]').first().isVisible();
}

async function openBookingPage(page) {
  let response;
  try {
    response = await page.goto(ORIGIN + BOOKING_PATH, { waitUntil: 'domcontentloaded', timeout: 20_000 });
  } catch {
    throw new RbsError('PORTAL_UNAVAILABLE', 'Could not reach RBS. Check your connection.');
  }
  if (response?.status() >= 500 || response?.status() === 429) {
    throw new RbsError('PORTAL_UNAVAILABLE', `RBS returned HTTP ${response.status()}.`);
  }
  return onBookingPage(page);
}

// A persistent context on a temporary profile. launch() followed by newContext() sometimes
// never returned (4 stalls in 242 launches), so that path is not used.
export async function launchContext() {
  const { chromium } = await import('playwright-core');
  try {
    // The server image runs without Chrome's sandbox, which containers usually block.
    return await chromium.launchPersistentContext('', BUNDLED_BROWSER ? { headless: true, timeout: 20_000 } :
      { channel: 'chrome', headless: true, chromiumSandbox: true, timeout: 20_000 });
  } catch {
    throw new RbsError('BROWSER_FAILED', 'Could not start the browser. Check that it is installed.');
  }
}

// Playwright puts no time limit on several browser calls, so one is added here.
export async function within(promise, ms) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new RbsError('BROWSER_FAILED', 'The browser stopped responding.')), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

// One warm browser and one page. NOT safe for concurrent use: the caller must serialise.
export function createSession({ launch = launchContext, prepare, credentials = loadCredentials,
  sessionFile = SESSION_FILE, blockFile = BLOCK_FILE, startMs = 15_000 } = {}) {
  let current;

  const discard = context => within(context.close(), 5_000).catch(() => {});

  async function close() {
    const closing = current;
    current = undefined;
    if (closing) await discard(closing.context);
  }

  async function open() {
    const context = await launch();
    try {
      return await within((async () => {
        await prepare?.(context);
        const saved = await loadCookies(sessionFile);
        if (saved?.cookies.length) await context.addCookies(saved.cookies);
        const state = { context, page: await context.newPage(), signedInAt: saved?.signedInAt ?? Date.now() };
        context.once('close', () => { if (current === state) current = undefined; });
        return state;
      })(), startMs);
    } catch (error) {
      await discard(context);
      throw error;
    }
  }

  async function start() {
    if (current && !current.page.isClosed()) return current;
    await close();
    // Nothing has been sent to SIT yet, so one fresh start is safe.
    current = await open().catch(open);
    return current;
  }

  // Leaves the page on a verified, signed-in booking page, using the password only if needed.
  async function ready(allowLogin, reuse) {
    const state = await timed('start browser', start);
    // Reads taken close together share one page load. Every request still asks RBS live.
    if (reuse && Date.now() - state.openedAt < REUSE_MS && await onBookingPage(state.page)) return state.page;
    if (await timed('open booking page', () => openBookingPage(state.page))) await liftDoubt(blockFile);
    else {
      if (!allowLogin) throw new RbsError('LOGIN_REQUIRED', 'You are not signed in to RBS.');
      await state.context.clearCookies();
      const secret = await credentials();
      if (!secret) throw new RbsError('NOT_CONFIGURED', 'Put SIT_USERNAME and SIT_PASSWORD in .env on the server.');
      await timed('sign in', () => autoSignIn(state.page, secret, openBookingPage, { file: blockFile }));
      state.signedInAt = Date.now();
    }
    await saveCookies(state.context, state.signedInAt, sessionFile);
    state.openedAt = Date.now();
    return state.page;
  }

  // A task is repeated once if the session expires while it runs, so it must be safe to run twice:
  // reads are; booking and cancelling remember that they have sent, and send nothing the second time.
  // `reuse` is for reads that send requests: only a request can show that a kept page has expired.
  async function run(task, { allowLogin = true, reuse = false } = {}) {
    try {
      try {
        return await task(await ready(allowLogin, reuse));
      } catch (error) {
        // An expired page that was kept may answer oddly rather than ask for sign-in, so any refusal
        // of a kept page's read is tried once more on a freshly loaded one.
        const stale = reuse && error.code === 'UNEXPECTED_RESPONSE';
        if (!stale && (error.code !== 'LOGIN_REQUIRED' || !allowLogin)) throw error;
        return await task(await ready(true));
      }
    } catch (error) {
      if (current) current.openedAt = 0;
      // Start clean next time after anything unexpected, such as a crashed page.
      if (!(error instanceof RbsError)) await close();
      throw error;
    }
  }

  // A sign-in block stays: only `unlock` lifts it, or the next request would repeat a rejected password.
  async function signOut() {
    await close();
    await rm(sessionFile, { force: true });
  }

  return { run, close, signOut, signedInAt: () => current?.signedInAt };
}
