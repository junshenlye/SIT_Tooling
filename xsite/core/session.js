import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  BLOCK_FILE, BUNDLED_BROWSER, ENV_FILE, HOME_PATH, LOGIN_HOST, ORIGIN, SESSION_FILE, SNAPSHOT_DIR, SSO_PATH, XsiteError,
} from './config.js';
import { loadCredentials, onHome, signIn } from './login.js';
import { apiRoot, collect, content, pageGet } from './collect.js';
import { pageFile, saveFiles } from './download.js';
import { readForums, writeForums } from './forums.js';
import { isCurrent, readModules } from './modules.js';
import { fetchRecordings, lookUpPasscode } from './zoom.js';
import { folderFor, writeSnapshot } from './snapshot.js';

// xSiTe's own cookies, and the SIT sign-in cookies that may renew them without a code.
const HOSTS = [new URL(ORIGIN).hostname, LOGIN_HOST];

export async function launchBrowser({ headless = true } = {}) {
  const { chromium } = await import('playwright-core');
  try {
    return await chromium.launchPersistentContext('', BUNDLED_BROWSER ? { headless: true, timeout: 20_000 } :
      { channel: 'chrome', headless, chromiumSandbox: true, timeout: 20_000 });
  } catch {
    throw new XsiteError('BROWSER_FAILED', 'Could not start the browser. Check that Chrome is installed.');
  }
}

// Playwright puts no time limit on closing, and a browser that will not close must not hold up the answer.
const shut = context => Promise.race([context.close(), delay(5_000, undefined, { ref: false })]).catch(() => {});

const opened = new Set();
let stops = 0;

// Ends whatever is running, for a job that takes too long. That job then fails with TIMEOUT.
export async function stop() {
  stops += 1;
  await Promise.all([...opened].map(shut));
}

async function browse(launch, task) {
  const round = stops;
  const inTime = () => {
    if (stops !== round) throw new XsiteError('TIMEOUT', 'xSiTe took too long and was stopped. Try again later.');
  };
  const context = await launch();
  opened.add(context);
  try {
    inTime();
    return await task(context);
  } finally {
    opened.delete(context);
    await shut(context);
    inTime(); // Also replaces an answer: one from a browser that was closed halfway is not complete.
  }
}

// The file is not encrypted: anything running as this user can read it and act as you.
async function save(context, times, file) {
  const cookies = (await context.cookies()).filter(cookie => HOSTS.includes(cookie.domain.replace(/^\./, '')));
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  // Written aside and renamed, so a `watch` running at the same time never reads half a file.
  const draft = `${file}.${process.pid}`;
  await writeFile(draft, JSON.stringify({ ...times, cookies }), { mode: 0o600 });
  await rename(draft, file);
}

async function load(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function open(page, path) {
  // Not `load`: callers only look at the address and then ask for data, so pictures and frames need not arrive.
  const visit = () => page.goto(ORIGIN + path, { waitUntil: 'domcontentloaded', timeout: 20_000 });
  let response;
  try {
    // Connections to xSiTe sometimes drop once, and loading a page again changes nothing.
    response = await visit().catch(visit);
  } catch {
    throw new XsiteError('PORTAL_UNAVAILABLE', 'Could not reach xSiTe. Check your connection.');
  }
  if (response?.status() >= 500 || response?.status() === 429) {
    throw new XsiteError('PORTAL_UNAVAILABLE', `SIT returned HTTP ${response.status()}.`);
  }
}

// Waits until the sign-in that started at SSO_PATH has come back home, or has stopped at the password form, which
// only `login` may fill in. `ms` bounds both.
async function renewal(page, ms) {
  // Both ends are caught: the one that loses fails later, when the page closes.
  const home = page.waitForURL(url => url.origin === ORIGIN && url.pathname.startsWith(HOME_PATH),
    { timeout: ms, waitUntil: 'domcontentloaded' }).catch(() => {});
  const form = page.locator('#passwordInput').waitFor({ state: 'visible', timeout: ms })
    .then(() => new URL(page.url()).hostname === LOGIN_HOST || home, () => home);
  await Promise.race([home, form]);
}

// Whether xSiTe's data interface answers this session, which later features would rely on.
const dataAnswers = page => page.evaluate(async () =>
  (await fetch('/d2l/api/lp/1.45/users/whoami')).status === 200).catch(() => false);

export async function login({ show = false, askCode, say, launch = launchBrowser,
  envFile = ENV_FILE, sessionFile = SESSION_FILE, blockFile = BLOCK_FILE, ...limits } = {}) {
  const credentials = await loadCredentials(envFile);
  if (!credentials) throw new XsiteError('NOT_CONFIGURED', `Put SIT_USERNAME and SIT_PASSWORD in ${envFile}`);
  return browse(() => launch({ headless: !show }), async context => {
    const page = await context.newPage();
    await signIn(page, credentials, {
      askCode: show ? undefined : askCode, say, file: blockFile,
      ...(show && { stepTimeout: 300_000 }), ...limits,
    });
    await save(context, { signedInAt: Date.now() }, sessionFile);
    return { data: await dataAnswers(page) };
  });
}

// Runs a task on a signed-in xSiTe page. Never sends the password: 'renewed' means the SIT sign-in
// cookie let us back in without it, and 'expired' means only `login` can.
export async function withSession(task, { launch = launchBrowser, sessionFile = SESSION_FILE, renewMs = 15_000 } = {}) {
  const saved = await load(sessionFile);
  if (!saved?.cookies?.length) return { state: 'none' };
  const { cookies, ...times } = saved;
  return browse(launch, async context => {
    await context.addCookies(cookies);
    const page = await context.newPage();
    let state = 'active';
    await open(page, HOME_PATH);
    if (!onHome(page)) {
      await open(page, SSO_PATH);
      await renewal(page, renewMs);
      if (!onHome(page)) return { state: 'expired', ...times };
      state = 'renewed';
      times.renewedAt = Date.now();
    }
    await save(context, times, sessionFile);
    return { state, ...times, ...await task(page) };
  });
}

export const check = options => withSession(async page => ({ data: await dataAnswers(page) }), options);

async function signedInOnly(task, options) {
  const result = await withSession(async page => ({ found: await task(page) }), options);
  if (result.found) return result.found;
  const error = new XsiteError('LOGIN_REQUIRED', 'Not signed in to xSiTe. Run: xsite login');
  // Set only when a saved session has ended, and then the task never ran.
  if (result.state === 'expired') error.expired = { signedInAt: result.signedInAt };
  throw error;
}

export const modules = options => signedInOnly(readModules, options);

export async function snapshot({ snapshotDir = SNAPSHOT_DIR, progress, ...options } = {}) {
  const found = await signedInOnly(async page =>
    collect(pageGet(page), (await readModules(page)).filter(module => isCurrent(module)), progress), options);
  return { ...await writeSnapshot(snapshotDir, found), folder: snapshotDir };
}

// Files of the current modules whose name or code contains `match`, into each module's files/ folder.
// With `moduleId` and `ids`, only those items of that one module: used to fetch a cleared file again.
export async function download({ match = '', moduleId, ids, say = () => {}, snapshotDir = SNAPSHOT_DIR, ...options } = {}) {
  return signedInOnly(async page => {
    const wantedText = match.toLowerCase();
    const chosen = (await readModules(page)).filter(module => isCurrent(module) &&
      (moduleId === undefined || String(module.id) === moduleId) &&
      `${module.name} ${module.code}`.toLowerCase().includes(wantedText));
    const get = pageGet(page);
    const file = pageFile(page);
    const root = await apiRoot(get);
    const done = [];
    for (const module of chosen) {
      const listed = await content(get, `${root}/${module.id}`);
      if (listed.state !== 'ok') {
        done.push({ name: module.name, state: listed.state });
        continue;
      }
      say(`${module.name}:`);
      const folder = await folderFor(snapshotDir, module);
      done.push({ name: module.name, state: 'ok', folder, ...await saveFiles(join(folder, 'files'),
        ids ? listed.items.filter(item => ids.includes(String(item.id))) : listed.items,
        item => file(`${root}/${module.id}/content/topics/${item.id}/file`), name => say(`  ${name}`), ids) });
    }
    return done;
  }, options);
}

const myId = async get => (await get('/d2l/api/lp/1.45/users/whoami')).body?.Identifier;

async function saveForums(get, root, module, snapshotDir, progress) {
  const read = await readForums(get, root, module.id, progress, await myId(get));
  const folder = await folderFor(snapshotDir, module);
  return { ...await writeForums(folder, module.name, read), folder };
}

// Every post of one current module's forums, saved into its folder.
export async function forums({ match, progress, snapshotDir = SNAPSHOT_DIR, ...options }) {
  return signedInOnly(async page => {
    const current = (await readModules(page)).filter(module => isCurrent(module));
    const found = current.filter(module =>
      `${module.name} ${module.code}`.toLowerCase().includes(match.toLowerCase()));
    if (found.length !== 1) {
      throw new XsiteError(found.length ? 'SEVERAL_MODULES' : 'NO_SUCH_MODULE',
        `${found.length ? 'Several modules match' : 'No module matches'}. Use one of: ` +
        (found.length ? found : current).map(module => module.name).join(', '));
    }
    const get = pageGet(page);
    return saveForums(get, await apiRoot(get), found[0], snapshotDir, progress);
  }, options);
}

// The forums of every current module. One that cannot be read keeps its last reading and is named.
export async function allForums({ snapshotDir = SNAPSHOT_DIR, progress = () => {}, ...options } = {}) {
  return signedInOnly(async page => {
    const current = (await readModules(page)).filter(module => isCurrent(module));
    const get = pageGet(page);
    const root = await apiRoot(get);
    const failed = [];
    for (const [done, module] of current.entries()) {
      progress(done, current.length);
      await saveForums(get, root, module, snapshotDir).catch(() => failed.push(module.name));
    }
    return { modules: current.length, failed };
  }, options);
}

// The watch link and passcode of one recording, read from Zoom now and not saved.
export async function passcode({ moduleId, id, link, ...options }) {
  return signedInOnly(async page => {
    const module = (await readModules(page)).find(module => isCurrent(module) && String(module.id) === moduleId);
    if (!module) {
      throw new XsiteError('NOT_CURRENT', 'xSiTe no longer has that module open, so its Zoom page is not read.');
    }
    return lookUpPasscode(page, module.id, id, { link });
  }, options);
}

// The Zoom recordings of current modules, or of the one with `moduleId`: what is listed, and transcripts that are new.
// Stops starting new ones after `budgetMs`, so that a refresh keeps its time.
export async function recordings({ moduleId, id, max, video, budgetMs = 10 * 60_000, snapshotDir = SNAPSHOT_DIR, ...options } = {}) {
  return signedInOnly(async page => {
    const chosen = (await readModules(page)).filter(module => isCurrent(module) &&
      (moduleId === undefined || String(module.id) === moduleId));
    const deadline = Date.now() + budgetMs;
    const done = [];
    for (const module of chosen) {
      const folder = await folderFor(snapshotDir, module);
      try {
        done.push({ name: module.name, ...await fetchRecordings(page, module.id, folder, { id, max, video, deadline }) });
      } catch (error) {
        // One asked for by the user says what went wrong. Otherwise the module is named and the others are still read.
        if (moduleId !== undefined && error instanceof XsiteError) throw error;
        done.push({ name: module.name, state: 'failed', listed: 0, added: 0, unavailable: 0, failed: 0 });
      }
    }
    return done;
  }, options);
}

export const signOut = ({ sessionFile = SESSION_FILE } = {}) => rm(sessionFile, { force: true });
