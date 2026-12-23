// Everything the tool can do, in one place. The MCP and Telegram layers only call these.
import { readdir, readFile, stat } from 'node:fs/promises';
import { activity, tasks } from '../core/agenda.js';
import { describe } from '../core/catalog.js';
import { SNAPSHOT_DIR, XsiteError } from '../core/config.js';
import { filePath, listFiles, readText } from '../core/files.js';
import { index } from '../core/forums.js';
import { findModule, readBrief, readOverview, readThread } from '../core/library.js';
import { isCurrent } from '../core/modules.js';
import { evict, evictedId, keepDays, used } from '../core/retention.js';
import * as session from '../core/session.js';
import { hints, search } from '../core/search.js';
import { createShelf } from '../core/shelf.js';
import { folderFor } from '../core/snapshot.js';

const CODE_WAIT = 3 * 60_000;
const SEND_LIMIT = 48 * 1024 * 1024; // Telegram refuses bigger documents from a bot.

export function createService({ xsite = session, root = SNAPSHOT_DIR, now = Date.now, patience = 45_000, auto, days = keepDays() } = {}) {
  const shelf = createShelf(root, now);
  // One browser at a time: two would write the saved session and the snapshot over each other.
  let queue = Promise.resolve();
  const inTurn = task => {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  };

  // If the session has expired and automatic sign-in is on: sign in, then run the task once more.
  // Call inside inTurn.
  async function signedIn(task) {
    try {
      return await task();
    } catch (error) {
      if (!error.expired || !await auto?.enabled()) throw error;
      await auto.signIn(error.expired.signedInAt);
      return task();
    }
  }

  async function status() {
    const found = await xsite.check();
    if (found.state !== 'expired' || !await auto?.enabled()) return found;
    try {
      await auto.signIn(found.signedInAt);
    } catch (error) {
      if (!(error instanceof XsiteError)) throw error;
      return { ...found, error: error.code, message: error.message };
    }
    return xsite.check();
  }

  // Only in modules that xSiTe still serves: a closed module's files could not be fetched again.
  async function clearOldFiles() {
    for (const module of (await xsite.modules()).filter(module => isCurrent(module, now()))) {
      const folder = await folderFor(root, module);
      await evict(folder, days, now(), await shelf.savedIn(folder));
    }
  }

  // The path of a downloaded file, fetching it again first if it was cleared.
  async function available(module, file) {
    const folder = await moduleFolder(module);
    let found = await filePath(folder, file);
    const id = await evictedId(folder, found.name);
    if (id !== null) {
      await inTurn(() => signedIn(() =>
        xsite.download({ moduleId: /_(\d+)$/.exec(folder)?.[1], ids: [id], snapshotDir: root })));
      found = await filePath(folder, found.name);
      if (await evictedId(folder, found.name) !== null) {
        throw new XsiteError('NO_SUCH_FILE', `${found.name} was cleared to save space and xSiTe would not give it again.`);
      }
    }
    await used(found.path);
    // Only a convenience: the file is handed over even if this cannot be written down.
    await shelf.opened(folder, found.name).catch(() => {});
    return { folder, ...found };
  }

  let running; // The refresh under way.
  let last; // How the newest refresh ended.
  function startRefresh() {
    running ??= inTurn(() => signedIn(async () => {
      await xsite.snapshot({ snapshotDir: root });
      const { failed } = await xsite.allForums({ snapshotDir: root });
      if (days) await clearOldFiles();
      return { at: now(), failedForums: failed };
    })).then(
      done => (last = { state: 'done', ...done }),
      error => (last = { state: 'failed', at: now(), error: error.code ?? 'FAILED',
        message: error instanceof XsiteError ? error.message : 'The refresh failed.' }),
    ).finally(() => { running = undefined; });
    return running;
  }

  let signing; // { asked, done, answer, said }
  function startSignIn() {
    let asked;
    const state = { said: '' };
    state.asked = new Promise(resolve => { asked = resolve; });
    const askCode = () => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new XsiteError('NO_CODE', 'No code arrived in time.')), CODE_WAIT);
      timer.unref?.();
      state.answer = code => { clearTimeout(timer); state.answer = undefined; resolve(code); };
      asked({ state: 'code_needed', message: state.said });
    });
    state.done = inTurn(() => xsite.login({ askCode, say: text => { state.said = text; } }))
      .then(async () => {
        await auto?.dismiss().catch(() => {});
        return { state: 'signed_in' };
      }).finally(() => { if (signing === state) signing = undefined; });
    state.done.catch(() => {});
    return state;
  }

  const moduleFolder = module => findModule(String(module ?? ''), root);
  const folders = async () => (await readdir(root, { withFileTypes: true }).catch(() => []))
    .filter(entry => entry.isDirectory()).map(entry => entry.name);
  const label = folder => folder.replace(/_\d+$/, '').replaceAll('-', ' ');

  return {
    // Reading what is already on disk.
    overview: () => readOverview(root),
    tasks: () => tasks(root, now()),
    activity: () => activity(root),
    module: ({ module, part, offset = 0 }) =>
      readBrief(String(module ?? ''), part, Math.max(0, Number(offset) || 0), root),
    search: input => search(input, root),
    hints: ({ module }) => hints({ module: String(module ?? '') }, root),
    files: async ({ module }) => listFiles(await moduleFolder(module)),
    async read({ module, file, offset = 0, pages }) {
      const { folder, name } = await available(module, file);
      return readText(folder, name, Math.max(0, Number(offset) || 0), pages);
    },
    thread: ({ module, thread }) => readThread(module, thread, root),
    // What /files shows. `module` in each answer is the folder name, which names one module exactly.
    async shelf() {
      const all = await folders();
      const listed = new Map(await Promise.all(all.map(async folder => [folder, await listFiles(`${root}/${folder}`)])));
      const { saved, recent } = await shelf.load();
      const show = entries => entries.filter(entry => listed.get(entry.folder)?.includes(entry.name))
        .map(entry => ({ module: entry.folder, file: entry.name, title: describe(entry.name).title }));
      return { saved: show(saved), recent: show(recent),
        modules: all.filter(folder => listed.get(folder).length).sort()
          .map(folder => ({ module: folder, label: label(folder), count: listed.get(folder).length })) };
    },
    async catalog({ module }) {
      const names = await listFiles(await moduleFolder(module));
      return names.map(file => ({ file, ...describe(file) }))
        .sort((a, b) => a.title.localeCompare(b.title, 'en', { numeric: true }));
    },
    // Keeps a file under Saved, fetching it first if it was cleared, or takes it off again.
    async pin({ module, file, remove = false }) {
      if (remove) {
        const folder = await moduleFolder(module);
        const { name } = await filePath(folder, file);
        await shelf.remove(folder, name);
        return { state: 'removed', file: name };
      }
      const { folder, name } = await available(module, file);
      await shelf.save(folder, name);
      return { state: 'saved', file: name };
    },
    async file({ module, file }) {
      const { name, path } = await available(module, file);
      if ((await stat(path)).size > SEND_LIMIT) throw new XsiteError('TOO_LARGE', `${name} is too large to send.`);
      return { name, data: (await readFile(path)).toString('base64') };
    },

    // Reading xSiTe.
    status: () => running || signing ? Promise.resolve({ state: 'busy', last }) :
      inTurn(async () => ({ ...await status(), last })),
    async refresh() {
      const job = startRefresh();
      let timer;
      const waited = new Promise(resolve => { timer = setTimeout(resolve, patience, { state: 'running' }); });
      return Promise.race([job, waited]).finally(() => clearTimeout(timer));
    },
    download: ({ module }) => inTurn(() => signedIn(() => {
      const id = /_(\d+)$/.exec(String(module ?? ''))?.[1]; // A folder name, from /files.
      return xsite.download({ ...(id ? { moduleId: id } : { match: String(module ?? '') }), snapshotDir: root });
    })),
    forums: ({ module }) => inTurn(() => signedIn(async () =>
      index(await xsite.forums({ match: String(module ?? ''), snapshotDir: root }), 40))),

    // For the owner only.
    async login() {
      signing ??= startSignIn();
      return Promise.race([signing.asked, signing.done]);
    },
    async code({ code }) {
      if (!signing?.answer) throw new XsiteError('NO_CODE_WANTED', 'No sign-in is waiting for a code.');
      const current = signing;
      current.answer(String(code ?? ''));
      return current.done;
    },
    // A message for the owner from the automatic sign-in, if one is waiting.
    notice: async ({ seen }) => (await auto?.notice(seen)) ?? null,
  };
}
