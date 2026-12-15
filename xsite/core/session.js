import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  BLOCK_FILE, BUNDLED_BROWSER, ENV_FILE, HOME_PATH, LOGIN_HOST, ORIGIN, SESSION_FILE, SNAPSHOT_DIR, SSO_PATH, XsiteError,
} from './config.js';
import { loadCredentials, onHome, signIn } from './login.js';
import { apiRoot, collectModule, pageGet } from './collect.js';
import { pageFile, saveFiles } from './download.js';
import { readForums, writeForums } from './forums.js';
import { isCurrent, readModules } from './modules.js';
import { listFiles, textOf } from './files.js';
import { folderFor, writeModule } from './store.js';
import { corrections, inTerm, termFor } from './term.js';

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
  const visit = () => page.goto(ORIGIN + path, { waitUntil: 'load', timeout: 20_000 });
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

// Whether xSiTe's data interface answers this session, which later features would rely on.
const dataAnswers = page => page.evaluate(async () =>
  (await fetch('/d2l/api/lp/1.45/users/whoami')).status === 200).catch(() => false);

export async function login({ show = false, askCode, say, launch = launchBrowser,
  envFile = ENV_FILE, sessionFile = SESSION_FILE, blockFile = BLOCK_FILE, ...limits } = {}) {
  const credentials = await loadCredentials(envFile);
  if (!credentials) throw new XsiteError('NOT_CONFIGURED', `Put SIT_USERNAME and SIT_PASSWORD in ${envFile}`);
  const context = await launch({ headless: !show });
  try {
    const page = await context.newPage();
    await signIn(page, credentials, {
      askCode: show ? undefined : askCode, say, file: blockFile,
      ...(show && { stepTimeout: 300_000 }), ...limits,
    });
    await save(context, { signedInAt: Date.now() }, sessionFile);
    return { data: await dataAnswers(page) };
  } finally {
    await context.close().catch(() => {});
  }
}

// Runs a task on a signed-in xSiTe page. Never sends the password: 'renewed' means the SIT sign-in
// cookie let us back in without it, and 'expired' means only `login` can.
export async function withSession(task, { launch = launchBrowser, sessionFile = SESSION_FILE, renewMs = 15_000 } = {}) {
  const saved = await load(sessionFile);
  if (!saved?.cookies?.length) return { state: 'none' };
  const { cookies, ...times } = saved;
  const context = await launch();
  try {
    await context.addCookies(cookies);
    const page = await context.newPage();
    let state = 'active';
    await open(page, HOME_PATH);
    if (!onHome(page)) {
      await open(page, SSO_PATH);
      await page.waitForURL(url => url.origin === ORIGIN && url.pathname.startsWith(HOME_PATH),
        { timeout: renewMs }).catch(() => {});
      if (!onHome(page)) return { state: 'expired', ...times };
      state = 'renewed';
      times.renewedAt = Date.now();
    }
    await save(context, times, sessionFile);
    return { state, ...times, ...await task(page) };
  } finally {
    await context.close().catch(() => {});
  }
}

export const check = options => withSession(async page => ({ data: await dataAnswers(page) }), options);

async function signedInOnly(task, options) {
  const result = await withSession(async page => ({ found: await task(page) }), options);
  if (!result.found) throw new XsiteError('LOGIN_REQUIRED', 'Not signed in to xSiTe. Run: xsite login');
  return result.found;
}

export const modules = options => signedInOnly(readModules, options);

const myId = async get => (await get('/d2l/api/lp/1.45/users/whoami')).body?.Identifier;

// The files one module offers: its content, and whatever is attached to assignments and announcements.
function offered(root, data) {
  const base = `${root}/${data.id}`;
  const list = data.sections.content.items.map(item => ({ ...item, path: `${base}/content/topics/${item.id}/file` }));
  const attached = (section, route) => {
    for (const item of data.sections[section].items) {
      for (const file of item.files ?? []) {
        const [, title, type] = /^(.*)\.([a-z0-9]{1,5})$/i.exec(file.name) ?? [null, file.name, 'file'];
        list.push({ id: `${section}-${item.id}-${file.id}`, title, type: type.toLowerCase(), modified: null,
          from: `Attached to ${item.title}`, path: `${base}/${route}/${item.id}/attachments/${file.id}` });
      }
    }
  };
  attached('assignments', 'dropbox/folders');
  attached('announcements', 'news');
  return list;
}

async function syncModule({ get, file, root, me }, module, snapshotDir) {
  const data = await collectModule(get, root, module);
  const folder = await folderFor(snapshotDir, module);
  const files = await saveFiles(join(folder, 'files'), offered(root, data), item => file(item.path));
  for (const name of await listFiles(folder)) await textOf(folder, name).catch(() => {});
  const problems = [...files.failed.map(title => `file "${title}"`), ...files.large.map(title => `too large "${title}"`)];
  try {
    const forums = await writeForums(folder, await readForums(get, root, module.id, undefined, me));
    if (forums.state === 'failed' || forums.topics.some(topic => ['failed', 'stale'].includes(topic.state))) {
      problems.push('forums');
    }
  } catch {
    problems.push('forums');
  }
  const stored = await writeModule(folder, { ...data, problems });
  for (const [name, section] of Object.entries(stored.sections)) {
    if (['failed', 'stale'].includes(section.state)) problems.push(name);
  }
  return { name: module.name, added: files.added, kept: files.kept, problems };
}

// Fetches everything for the modules of one trimester: details, files, attachments and forums.
export async function sync({ term, module = '', progress = () => {}, snapshotDir = SNAPSHOT_DIR, ...options } = {}) {
  return signedInOnly(async page => {
    const fixed = await corrections(snapshotDir);
    const listed = (await readModules(page)).filter(each => each.open)
      .map(each => ({ ...each, term: termFor(each, fixed) }));
    const words = module.toLowerCase().split(/\s+/).filter(Boolean);
    // With no trimester named, only what is running now.
    const chosen = (!term || term === 'current' ? listed.filter(each => isCurrent(each)) : inTerm(listed, term))
      .filter(each => words.every(word => `${each.name} ${each.code}`.toLowerCase().includes(word)));
    if (!chosen.length) throw new XsiteError('NO_SUCH_MODULE', 'No module matches that module and trimester.');
    const get = pageGet(page);
    const reading = { get, file: pageFile(page), root: await apiRoot(get), me: await myId(get) };
    const done = [];
    for (const each of chosen) {
      progress(done.length, chosen.length);
      // One module that breaks does not lose the others.
      done.push(await syncModule(reading, each, snapshotDir)
        .catch(() => ({ name: each.name, added: 0, kept: 0, problems: ['the whole module'] })));
    }
    return { modules: done };
  }, options);
}

export const signOut = ({ sessionFile = SESSION_FILE } = {}) => rm(sessionFile, { force: true });
