// Password from .env, second step from the person.
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import {
  BLOCK_FILE, CODE_HOSTS, ENV_FILE, HOME_PATH, LOGIN_HOST, ORIGIN, SSO_PATH, XsiteError,
} from './config.js';

const COOLDOWN = 15 * 60 * 1000;
const CODE_INPUT = ['text', 'tel', 'number'].map(type => `input[type=${type}]:visible`)
  .concat('input:not([type]):visible').join(', ');

// Read straight from the file so the password never enters the environment Chrome inherits.
export async function loadCredentials(file = ENV_FILE) {
  let info;
  try {
    info = await stat(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new XsiteError('BAD_ENV_FILE', `${file} could not be read.`);
  }
  if (process.platform !== 'win32' && info.mode & 0o077) {
    throw new XsiteError('BAD_ENV_FILE', `Other users can read ${file}. Run: chmod 600 "${file}"`);
  }
  const { SIT_USERNAME: username, SIT_PASSWORD: password } = parseEnv(await readFile(file, 'utf8'));
  return username && password ? { username, password } : null;
}

const REASONS = {
  rejected: 'SIT rejected the username or password. Fix .env, then run: xsite unlock',
  unclear: 'A sign-in attempt is running or did not finish. Wait 15 minutes or run: xsite unlock',
};

// A wrong password repeated by a script can lock the school account, so failures stick.
async function assertNotBlocked(file) {
  let block;
  try {
    block = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw new XsiteError('LOGIN_BLOCKED', 'The sign-in block file is unreadable. Run: xsite unlock');
  }
  if (block.reason === 'unclear' && Date.now() - block.at >= COOLDOWN) return;
  throw new XsiteError('LOGIN_BLOCKED', REASONS[block.reason] ?? REASONS.unclear);
}

async function block(file, reason) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify({ reason, at: Date.now() }), { mode: 0o600 });
}

export const unlock = (file = BLOCK_FILE) => rm(file, { force: true });

export const onHome = page => {
  const url = new URL(page.url());
  return url.origin === ORIGIN && url.pathname.startsWith(HOME_PATH);
};

const onHost = (page, hosts) => {
  const url = new URL(page.url());
  return url.protocol === 'https:' && hosts.includes(url.hostname);
};

const visible = locator => locator.first().isVisible().catch(() => false);
const textOf = async (page, selector) =>
  (await page.locator(selector).first().innerText({ timeout: 500 }).catch(() => '')).trim();
const pageText = async page => (await textOf(page, 'body')).replace(/\n{2,}/g, '\n').slice(0, 800);

// What an unrecognised step looks like, without any typed value or query string.
export async function describe(page) {
  const url = new URL(page.url());
  const controls = await page.locator('input:visible, button:visible, select:visible, a:visible')
    .evaluateAll(nodes => nodes.slice(0, 20).map(node => ['<' + node.tagName.toLowerCase(),
      node.type && `type=${node.type}`, node.id && `id=${node.id}`, node.name && `name=${node.name}`]
      .filter(Boolean).join(' ') + '> ' + (node.innerText || '').trim().slice(0, 60)))
    .catch(() => []);
  return `Page: ${url.host}${url.pathname}\n${await pageText(page)}\nControls:\n${controls.join('\n')}`;
}

// Submits the password once and a code at most once.
// Without askCode, the second step is left to the person at a visible window.
export async function signIn(page, { username, password }, { askCode, say = () => {},
  file = BLOCK_FILE, timeout = 30_000, stepTimeout = 180_000 } = {}) {
  await assertNotBlocked(file);
  try {
    await page.goto(ORIGIN + SSO_PATH, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    await page.locator('#passwordInput').waitFor({ state: 'visible', timeout: 15_000 });
  } catch {
    throw new XsiteError('PORTAL_UNAVAILABLE', 'The SIT sign-in page did not load.');
  }
  if (!onHost(page, [LOGIN_HOST])) {
    throw new XsiteError('UNEXPECTED_LOGIN_PAGE', 'The sign-in page is not on the SIT login host.');
  }

  await block(file, 'unclear'); // Written first, so a crash cannot cause an immediate retry.
  try {
    await page.locator('#userNameInput').fill(username);
    await page.locator('#passwordInput').fill(password);
    await page.locator('#submitButton').click();
  } catch {
    // Playwright errors can quote the typed value, so they are never passed on.
    throw new XsiteError('LOGIN_FAILED', 'The SIT sign-in form could not be submitted.');
  }

  let deadline = Date.now() + timeout;
  let secondStep = false;
  let codeSent = false;
  let shown = '';
  while (Date.now() < deadline) {
    await delay(500);
    if (onHome(page)) return unlock(file);
    const passwordPage = await visible(page.locator('#passwordInput'));
    const error = await textOf(page, '#errorText');
    if (passwordPage) {
      if (error && !secondStep) {
        await block(file, 'rejected');
        throw new XsiteError('LOGIN_BLOCKED', REASONS.rejected);
      }
      continue;
    }
    if (!onHost(page, CODE_HOSTS)) continue;
    if (codeSent) {
      if (error) throw new XsiteError('CODE_REJECTED', `SIT did not accept the code: ${error}`);
      continue;
    }
    const input = page.locator(CODE_INPUT);
    const wantsCode = await visible(input);
    const text = await pageText(page);
    if (!text) continue;
    if (!secondStep) deadline = Date.now() + stepTimeout;
    secondStep = true;
    if (text !== shown) say(`SIT says:\n${shown = text}`);
    if (wantsCode && askCode) {
      await unlock(file); // The password was accepted, so stopping here must not block the next try.
      const code = (await askCode()).trim();
      if (!code) throw new XsiteError('NO_CODE', 'No code was entered.');
      try {
        await input.first().fill(code);
        await input.first().press('Enter');
      } catch {
        throw new XsiteError('CODE_FAILED', 'The code could not be submitted. It may have timed out.');
      }
      codeSent = true;
      deadline = Date.now() + timeout;
    }
  }
  if (secondStep) {
    await unlock(file);
    throw new XsiteError('UNKNOWN_STEP', 'Sign-in stopped at a step this tool does not know. ' +
      `Try: xsite login --show\nTo fix the tool, share this (blank out names and numbers):\n${await describe(page)}`);
  }
  throw new XsiteError('LOGIN_FAILED', 'Sign-in did not complete. Automatic retry is paused for 15 minutes.');
}
