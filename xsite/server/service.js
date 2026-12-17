// Everything the tool can do, in one place. The MCP and Telegram layers only call these.
import { readdir, readFile, stat } from 'node:fs/promises';
import { activity, tasks } from '../core/agenda.js';
import { SNAPSHOT_DIR, XsiteError } from '../core/config.js';
import { createDrafts } from '../core/drafts.js';
import { filePath, listFiles, readText } from '../core/files.js';
import { index } from '../core/forums.js';
import { findModule, readModule, readOverview, readThread } from '../core/library.js';
import * as session from '../core/session.js';

const CODE_WAIT = 3 * 60_000;
const SEND_LIMIT = 48 * 1024 * 1024; // Telegram refuses bigger documents from a bot.

export function createService({ xsite = session, root = SNAPSHOT_DIR, drafts = createDrafts(),
  now = Date.now, patience = 45_000, auto } = {}) {
  // One browser at a time: two would write the saved session and the snapshot over each other.
  let queue = Promise.resolve();
  const inTurn = task => {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  };

  // If the session has expired and automatic sign-in is on: sign in, then run the task once more.
  // Call inside inTurn. Never for posting a reply.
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

  let running; // The refresh under way.
  let last; // How the newest refresh ended.
  function startRefresh() {
    running ??= inTurn(() => signedIn(async () => {
      await xsite.snapshot({ snapshotDir: root });
      const { failed } = await xsite.allForums({ snapshotDir: root });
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

  return {
    // Reading what is already on disk.
    overview: () => readOverview(root),
    tasks: () => tasks(root, now()),
    activity: () => activity(root),
    async module({ module }) {
      const { summary, files } = await readModule(module, root);
      const names = files.map(file => file.slice(file.lastIndexOf('/') + 1));
      return `${summary}\n## Downloaded files\n\n${names.join('\n') || 'None.'}\n`;
    },
    files: async ({ module }) => listFiles(await moduleFolder(module)),
    read: async ({ module, file, offset = 0 }) =>
      readText(await moduleFolder(module), file, Math.max(0, Number(offset) || 0)),
    thread: ({ module, thread }) => readThread(module, thread, root),
    drafts: () => drafts.waiting(),
    // The snapshot's folder names, without the id that ends each one.
    modules: async () => (await readdir(root, { withFileTypes: true }).catch(() => []))
      .filter(entry => entry.isDirectory()).map(entry => entry.name.replace(/_\d+$/, '').replaceAll('-', ' ')).sort(),
    async file({ module, file }) {
      const { name, path } = await filePath(await moduleFolder(module), file);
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
    download: ({ module }) => inTurn(() => signedIn(() =>
      xsite.download({ match: String(module ?? ''), snapshotDir: root }))),
    forums: ({ module }) => inTurn(() => signedIn(async () =>
      index(await xsite.forums({ match: String(module ?? ''), snapshotDir: root }), 40))),

    // Writing a reply down. Nothing is sent.
    draft: async ({ module, thread, post, text }) =>
      drafts.add({ folder: await moduleFolder(module), thread, post, text }),

    // For the owner only: these sign in, or act in your name.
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
    discard: async ({ id }) => drafts.move(id, ['draft', 'unknown', 'sending'], 'discarded'),
    async post({ id }) {
      const draft = await drafts.move(id, ['draft'], 'sending');
      try {
        const sent = await inTurn(() => xsite.reply(draft));
        await drafts.move(id, ['sending'], 'posted');
        return { state: 'posted', ...sent };
      } catch (error) {
        // Only a failure that proves nothing was sent lets the draft be tried again.
        const unsent = ['NOT_SENT', 'REFUSED', 'LOGIN_REQUIRED', 'PORTAL_UNAVAILABLE', 'BROWSER_FAILED']
          .includes(error.code);
        await drafts.move(id, ['sending'], unsent ? 'draft' : 'unknown', error.code);
        if (unsent) throw error;
        throw new XsiteError('UNKNOWN_OUTCOME', 'The reply may or may not have been posted. Check the forum.');
      }
    },
  };
}
