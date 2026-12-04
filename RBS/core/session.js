import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BLOCK_FILE, BOOKING_PATH, BUNDLED_BROWSER, ORIGIN, RbsError, SESSION_FILE } from './config.js';
import { autoSignIn, loadCredentials } from './login.js';

const HOST = new URL(ORIGIN).hostname;
const MAX_AGE = 24 * 60 * 60 * 1000;
const SIGN_IN_LIMIT = 180_000;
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

export async function signOut() {
  await Promise.all([SESSION_FILE, BLOCK_FILE].map(file => rm(file, { force: true })));
  return { status: 'signed_out', note: 'Saved cookies were deleted. Your .env file was not touched.' };
}

async function launch(headless) {
  const { chromium } = await import('playwright-core');
  try {
    // The server image runs without Chrome's sandbox, which containers usually block.
    return await chromium.launch(BUNDLED_BROWSER ? { headless: true } :
      { channel: 'chrome', headless, chromiumSandbox: true });
  } catch {
    throw new RbsError('BROWSER_FAILED', 'Could not start the browser. Check that it is installed.');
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

// Used when there is no .env: you sign in yourself in the visible window.
async function waitForSignIn(context, signal) {
  const first = context.pages()[0] ?? await context.newPage();
  await first.goto(ORIGIN, { waitUntil: 'domcontentloaded' }).catch(() => {});
  const deadline = Date.now() + SIGN_IN_LIMIT;
  let nextProbe = 0;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new RbsError('CANCELLED', 'The request was cancelled.');
    const pages = context.pages();
    if (!pages.length) throw new RbsError('SIGN_IN_CANCELLED', 'The sign-in window was closed.');
    for (const page of pages) if (await onBookingPage(page).catch(() => false)) return page;
    // Sign-in can finish on another page, so quietly check the booking page as well.
    if (Date.now() >= nextProbe) {
      nextProbe = Date.now() + 6000;
      const reply = await context.request.get(ORIGIN + BOOKING_PATH, { maxRedirects: 0 }).catch(() => null);
      if (reply?.status() === 200) {
        const probe = await context.newPage();
        if (await openBookingPage(probe).catch(() => false)) return probe;
        await probe.close();
      }
    }
    await delay(500);
  }
  throw new RbsError('SIGN_IN_TIMEOUT', 'Sign-in was not completed within three minutes.');
}

// Runs task(page) on a verified, signed-in booking page, then closes the browser.
// Order: saved cookies, then .env credentials, then (laptop only) a window for you to sign in.
export async function withSession(task, { interactive = true, signal, log = () => {} } = {}) {
  let browser = await launch(true);
  try {
    let context = await browser.newContext();
    const saved = await loadCookies();
    if (saved?.cookies.length) await context.addCookies(saved.cookies);
    let page = await context.newPage();
    let signedInAt = saved?.signedInAt ?? Date.now();
    if (!await openBookingPage(page)) {
      if (!interactive) throw new RbsError('LOGIN_REQUIRED', 'You are not signed in to RBS.');
      await context.clearCookies();
      const credentials = await loadCredentials();
      if (credentials) {
        log('Signing in to SIT.');
        await autoSignIn(page, credentials, openBookingPage);
      } else {
        if (BUNDLED_BROWSER) throw new RbsError('NOT_CONFIGURED', 'Put SIT_USERNAME and SIT_PASSWORD in .env.');
        await browser.close();
        browser = await launch(false);
        context = await browser.newContext();
        log('Sign in to SIT in the Chrome window. The task continues automatically.');
        page = await waitForSignIn(context, signal);
      }
      signedInAt = Date.now();
    }
    await saveCookies(context, signedInAt);
    return await task(page);
  } finally {
    await browser.close();
  }
}
