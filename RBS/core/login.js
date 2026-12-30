// Unattended sign-in with the credentials in .env.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BLOCK_FILE, ENV_FILE, LOGIN_HOST, ORIGIN, RbsError } from '../shared/config.js';
import { readEnvFile } from '../shared/env.js';

const COOLDOWN = 15 * 60 * 1000;

export async function loadCredentials(file = ENV_FILE) {
  const { SIT_USERNAME: username, SIT_PASSWORD: password } = await readEnvFile(file);
  return username && password ? { username, password } : null;
}

const REASONS = {
  rejected: 'SIT rejected the username or password. Fix .env, then run: rbs unlock',
  mfa: 'SIT asked for something besides the password, such as MFA. Sign in by hand to check, then run: rbs unlock',
  unclear: 'A sign-in attempt is running or did not finish. Wait 15 minutes or run: rbs unlock',
};

// A wrong password repeated by a script can lock the school account, so failures stick.
async function assertNotBlocked(file) {
  let block;
  try {
    block = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw new RbsError('LOGIN_BLOCKED', 'The sign-in block file is unreadable. Run: rbs unlock');
  }
  if (block.reason === 'unclear' && Date.now() - block.at >= COOLDOWN) return;
  throw new RbsError('LOGIN_BLOCKED', REASONS[block.reason] ?? REASONS.unclear);
}

async function block(file, reason) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify({ reason, at: Date.now() }), { mode: 0o600 });
}

export const unlock = (file = BLOCK_FILE) => rm(file, { force: true });

// For when RBS is seen to be signed in without the password: that attempt did get through, only slowly. A rejected
// password, and a block file that cannot be read, stay until `unlock`.
export async function liftDoubt(file = BLOCK_FILE) {
  try {
    const { reason } = JSON.parse(await readFile(file, 'utf8'));
    if (reason === 'mfa' || reason === 'unclear') await unlock(file);
  } catch { /* No block, or one that only `unlock` may lift. */ }
}

const onLoginHost = page => {
  const url = new URL(page.url());
  return url.protocol === 'https:' && url.hostname === LOGIN_HOST;
};

// Submits the password at most once. isSignedIn(page) opens and verifies the booking page.
export async function autoSignIn(page, { username, password }, isSignedIn,
  // SIT can be slow. With the page loads before it, this still ends well inside the server's time for one job.
  { file = BLOCK_FILE, timeout = 45_000 } = {}) {
  await assertNotBlocked(file);
  try {
    await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded', timeout: 20_000 });
    await page.locator('#passwordInput').waitFor({ state: 'visible', timeout: 15_000 });
  } catch {
    throw new RbsError('PORTAL_UNAVAILABLE', 'The SIT sign-in page did not load.');
  }
  if (!onLoginHost(page)) throw new RbsError('UNEXPECTED_LOGIN_PAGE', 'The sign-in page is not on the SIT login host.');

  await block(file, 'unclear'); // Written first, so a crash cannot cause an immediate retry.
  try {
    await page.locator('#userNameInput').fill(username);
    await page.locator('#passwordInput').fill(password);
    await page.locator('#submitButton').click();
  } catch {
    // Playwright errors can quote the typed value, so they are never passed on.
    throw new RbsError('LOGIN_FAILED', 'The SIT sign-in form could not be submitted.');
  }

  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    await delay(500);
    if (new URL(page.url()).origin === ORIGIN) {
      // Let RBS finish setting up the session before navigating elsewhere.
      await page.waitForLoadState('load', { timeout: 10_000 }).catch(() => {});
      if (await isSignedIn(page)) return unlock(file);
      break;
    }
    const message = await page.locator('#errorText').innerText({ timeout: 500 }).catch(() => '');
    if (message.trim()) {
      await block(file, 'rejected');
      throw new RbsError('LOGIN_BLOCKED', REASONS.rejected);
    }
  }
  const url = new URL(page.url());
  const hasPasswordField = await page.locator('#passwordInput').isVisible().catch(() => false);
  if (url.origin !== ORIGIN && url.protocol === 'https:' && !hasPasswordField) {
    await block(file, 'mfa');
    throw new RbsError('LOGIN_BLOCKED', REASONS.mfa);
  }
  throw new RbsError('LOGIN_FAILED', 'Sign-in did not complete. Automatic retry is paused for 15 minutes.');
}
