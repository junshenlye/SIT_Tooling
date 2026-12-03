import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdir, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { bookingPath, portal, portalUrl, profile, readMap, TaskError } from './config.mjs';

import { sessionBundleStore } from './session-bundle.mjs';

const loginHosts = new Set(['fs.singaporetech.edu.sg', 'login.microsoftonline.com']);
const openTimeout = 20_000;
// Each MCP call may report progress and cancel its own sign-in wait.
export const sessionRequest = new AsyncLocalStorage();

async function hasSavedProfile() {
  try {
    return (await stat(resolve(profile, 'Local State'))).isFile();
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw new TaskError('PROFILE_UNAVAILABLE', 'The dedicated Chrome profile is not readable.');
  }
}

async function launch(headless) {
  const home = homedir();
  const personalProfiles = [
    resolve(home, 'Library/Application Support/Google/Chrome'),
    resolve(home, '.config/google-chrome'),
    resolve(process.env.LOCALAPPDATA || resolve(home, 'AppData/Local'), 'Google/Chrome/User Data'),
  ];
  if (personalProfiles.some(path => profile === path || profile.startsWith(`${path}/`))) {
    throw new TaskError('INVALID_CONFIGURATION', 'Choose a dedicated SIT_Tooling Chrome profile.');
  }
  try {
    await mkdir(profile, { recursive: true, mode: 0o700 });
  } catch {
    throw new TaskError('PROFILE_UNAVAILABLE', 'The dedicated Chrome profile directory is not writable.');
  }
  const { chromium } = await import('playwright-core');
  try {
    return await chromium.launchPersistentContext(profile, {
      channel: 'chrome', headless, chromiumSandbox: true, timeout: openTimeout,
    });
  } catch (error) {
    if (/processsingleton|singletonlock|profile.*in use/i.test(String(error))) {
      throw new TaskError('PROFILE_BUSY', 'Close the SIT_Tooling Chrome window or let the other task finish.');
    }
    if (/executable.*(?:doesn.t exist|not found)|distribution.*not found/i.test(String(error))) {
      throw new TaskError('CHROME_NOT_INSTALLED', 'Google Chrome could not be found on the machine running SIT_Tooling.');
    }
    const message = /SIGABRT/i.test(String(error)) ? 'Google Chrome aborted during startup (SIGABRT).' :
      'Google Chrome could not start with the dedicated SIT profile.';
    throw new TaskError('BROWSER_START_FAILED', message);
  }
}

export async function authState(page, evidence) {
  const current = new URL(page.url());
  if (loginHosts.has(current.hostname) || (current.origin === portal.origin &&
      current.pathname.toLowerCase() === '/home/errorpage' &&
      (current.searchParams.get('code') === '1001' || current.searchParams.get('exceptionMsg') === 'sessiontimeout')) ||
      (current.origin === portal.origin && /\/Account\/(Login|SignIn)\/?$/i.test(current.pathname))) {
    return 'login_required';
  }
  if (current.origin !== portal.origin || /^\/Account\//i.test(current.pathname)) return 'unknown';
  if (await page.locator('input[type=password]').first().isVisible()) return 'login_required';
  if (!evidence && current.pathname.toLowerCase() === bookingPath.toLowerCase()) {
    if (await page.locator('input[name="__RequestVerificationToken"]').count()) return 'connected';
    // A missing booking form can also indicate a portal change.
    return 'unknown';
  }
  const marker = evidence || '#btnLogout';
  if (await page.locator(marker).first().isVisible()) return 'connected';
  return 'unknown';
}

async function navigate(page, path) {
  try {
    const response = await page.goto(portalUrl(path), { waitUntil: 'domcontentloaded', timeout: openTimeout });
    if (response?.status() === 401 && new URL(page.url()).origin === portal.origin) {
      throw new TaskError('LOGIN_REQUIRED', 'RBS requires sign-in.');
    }
    if (response && response.status() >= 400) {
      throw new TaskError('PORTAL_UNAVAILABLE', `RBS returned HTTP ${response.status()}.`);
    }
  } catch (error) {
    if (error instanceof TaskError) throw error;
    throw new TaskError('PORTAL_UNAVAILABLE', 'Could not load the official RBS page.');
  }
}

async function waitForState(page, marker, { timeout, acceptLogin }) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    checkCancelled();
    if (page.isClosed()) throw new TaskError('SIGN_IN_CANCELLED', 'The SIT Chrome window was closed.');
    const state = await authState(page, marker);
    if (state === 'connected' || (acceptLogin && state === 'login_required')) return state;
    await delay(500);
  }
  return 'unknown';
}

function checkCancelled() {
  if (sessionRequest.getStore()?.signal?.aborted) {
    throw new TaskError('REQUEST_CANCELLED', 'The room request was cancelled.');
  }
}

async function report(message) {
  await sessionRequest.getStore()?.progress?.(message);
}

function isTarget(page, target) {
  const url = new URL(page.url());
  return url.origin === target.origin && url.pathname.toLowerCase() === target.pathname.toLowerCase();
}

async function interactivePage(context, path, marker) {
  const initial = context.pages()[0] || await context.newPage();
  // The root starts SSO even when a direct booking link shows a session-timeout page.
  await navigate(initial, '/');
  await report('Finish SIT sign-in and MFA in the Chrome window. Your request will continue automatically.');
  const deadline = Date.now() + 180_000;
  const target = new URL(portalUrl(path));
  let nextProbe = 0;
  while (Date.now() < deadline) {
    checkCancelled();
    const pages = context.pages().filter(page => !page.isClosed());
    if (!pages.length) throw new TaskError('SIGN_IN_CANCELLED', 'The SIT sign-in window was closed.');
    for (const page of pages.reverse()) {
      if (isTarget(page, target) && await authState(page, marker) === 'connected') return page;
    }
    // A popup can finish MFA and disappear while the original tab still shows SSO.
    // Check the protected page in this context without navigating a user's login tab.
    if (Date.now() >= nextProbe) {
      nextProbe = Date.now() + 6000;
      const reply = await context.request.get(target.href, { maxRedirects: 0, timeout: openTimeout })
        .catch(() => { throw new TaskError('PORTAL_UNAVAILABLE', 'Could not reach RBS to verify sign-in.'); });
      const status = reply.status();
      await reply.dispose();
      if (status === 429 || status >= 500) throw new TaskError('PORTAL_UNAVAILABLE', `RBS returned HTTP ${status}.`);
      if (status === 200) {
        const probe = await context.newPage();
        let verified = false;
        try {
          await navigate(probe, path);
          verified = isTarget(probe, target) &&
            await waitForState(probe, marker, { timeout: 1500, acceptLogin: true }) === 'connected';
          if (verified) return probe;
        } catch (error) {
          if (error.code !== 'LOGIN_REQUIRED') throw error;
        } finally {
          if (!verified) {
            await probe.close();
            if (!pages[0].isClosed()) await pages[0].bringToFront();
          }
        }
      }
    }
    await delay(500);
  }
  throw new TaskError('SIGN_IN_TIMEOUT', 'SIT did not return a verified RBS page within three minutes.');
}

export function createSessionManager({ open = launch, saved = hasSavedProfile, settings = readMap, bundles = sessionBundleStore() } = {}) {
  let keepWarm = false;
  let current;
  let idleTimer;

  async function close() {
    clearTimeout(idleTimer);
    const active = current;
    current = undefined;
    await active?.context.close();
  }

  async function acquire(headless) {
    const context = await open(headless);
    const active = { context, page: undefined };
    current = active;
    context.once('close', () => { if (current === active) current = undefined; });
    return active;
  }

  async function run(task, { bookingPage = false, interactive = true } = {}) {
    checkCancelled();
    clearTimeout(idleTimer);
    const config = settings();
    const path = bookingPage ? bookingPath : config.authPath || bookingPath;
    let bundle;
    async function runVerified(active, page, source) {
      active.page = page;
      checkCancelled();
      await bundles.save(active.context, source === 'sign_in' ? undefined : bundle?.expiresAt);
      if (source === 'sign_in') await report('RBS verified the session and saved it. Continuing your request.');
      checkCancelled();
      return task(page, config, { reused: source !== 'sign_in' });
    }

    async function check(active, source) {
      const page = active.page && !active.page.isClosed() ? active.page :
        active.context.pages()[0] || await active.context.newPage();
      try {
        await navigate(page, path);
        const state = await waitForState(page, config.authMarker, { timeout: 7000, acceptLogin: true });
        if (state === 'login_required') return { loginRequired: true };
        if (state !== 'connected' || !isTarget(page, new URL(portalUrl(path)))) {
          throw new TaskError('AUTH_UNVERIFIED', 'RBS loaded but its authenticated view could not be verified.');
        }
        return { result: await runVerified(active, page, source) };
      } catch (error) {
        if (error.code === 'LOGIN_REQUIRED') return { loginRequired: true };
        throw error;
      }
    }

    try {
      bundle = await bundles.load();
      const hasProfile = current || await saved();
      if (hasProfile || bundle) {
        const active = current || await acquire(true);
        if (hasProfile) {
          const attempt = await check(active, 'profile');
          if (!attempt.loginRequired) return attempt.result;
        }
        if (bundle) {
          const cookies = bundle.cookies.filter(cookie => cookie.expires === -1 || cookie.expires > Date.now() / 1000);
          if (cookies.length) {
            await active.context.addCookies(cookies);
            const attempt = await check(active, 'bundle');
            if (!attempt.loginRequired) return attempt.result;
          }
        }
        if (!interactive) throw new TaskError('LOGIN_REQUIRED', 'RBS requires sign-in.');
      } else if (!interactive) {
        throw new TaskError('NOT_CONFIGURED', 'There is no saved SIT browser profile or session bundle.');
      }
      checkCancelled();
      await close();
      const active = await acquire(false);
      const page = await interactivePage(active.context, path, config.authMarker);
      return await runVerified(active, page, 'sign_in');
    } finally {
      if (!keepWarm || (current && !current.page)) await close();
      else if (current) {
        // Release the profile lock for other chats after this call goes idle.
        idleTimer = setTimeout(() => { void close().catch(() => {}); }, 30_000);
        idleTimer.unref();
      }
    }
  }

  async function status() {
    try {
      return await run(async () => ({ status: 'connected', checked_at: new Date().toISOString() }), { interactive: false });
    } catch (error) {
      if (!(error instanceof TaskError)) throw error;
      return { status: error.code.toLowerCase(), message: error.message,
        ...(['LOGIN_REQUIRED', 'NOT_CONFIGURED'].includes(error.code) ? { next: 'connect_sit' } : {}) };
    }
  }

  return { run, status, close, keepWarm() { keepWarm = true; } };
}

const manager = createSessionManager();
export const withRbsSession = manager.run;
export const sessionStatus = manager.status;
export const keepBrowserWarm = manager.keepWarm;
export const closeWarmBrowser = manager.close;

export async function saveSessionBundle() {
  return withRbsSession(async (_page, _config, { reused }) => ({ status: 'saved', reused }), { bookingPage: true });
}

export async function connect({ inspect } = {}) {
  if (!inspect) return withRbsSession(async (_page, _config, result) => ({ status: 'connected', ...result }));
  await closeWarmBrowser();
  const context = await launch(false);
  try {
    await navigate(context.pages()[0] || await context.newPage(), '/');
    return await inspect(context);
  } finally {
    await context.close();
  }
}

export { navigate };
