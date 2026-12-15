// Everything the tool can do, in one place. The MCP and Telegram layers only call these.
import { SNAPSHOT_DIR, XsiteError } from '../core/config.js';
import { deadlines, list, open, search } from '../core/library.js';
import * as session from '../core/session.js';

const CODE_WAIT = 3 * 60_000;

export function createService({ xsite = session, root = SNAPSHOT_DIR, now = Date.now, patience = 45_000 } = {}) {
  // One browser at a time: two would write the saved session and the files over each other.
  let queue = Promise.resolve();
  const inTurn = task => {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  };

  let running; // The sync under way.
  let last; // How the newest sync ended.
  function startSync({ term, module }) {
    running ??= inTurn(() => xsite.sync({ term, module, snapshotDir: root })).then(
      ({ modules }) => (last = { state: 'done', at: now(), modules: modules.length,
        newFiles: modules.reduce((sum, each) => sum + each.added, 0),
        problems: modules.filter(each => each.problems.length)
          .map(each => `${each.name}: ${each.problems.slice(0, 5).join(', ')}`) }),
      error => (last = { state: 'failed', at: now(), error: error.code ?? 'FAILED',
        message: error instanceof XsiteError ? error.message : 'The sync failed.' }),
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
      .then(() => ({ state: 'signed_in' })).finally(() => { if (signing === state) signing = undefined; });
    state.done.catch(() => {});
    return state;
  }

  return {
    // Reading what is already on disk.
    search: input => search(input, root, now()),
    list: input => list(input, root, now()),
    open: input => open(input, root, now()),
    deadlines: input => deadlines(input, root, now()),

    // Reading xSiTe.
    status: () => running || signing ? Promise.resolve({ state: 'busy', last }) :
      inTurn(async () => ({ ...await xsite.check(), last })),
    async sync(input = {}) {
      const job = startSync(input);
      let timer;
      const waited = new Promise(resolve => { timer = setTimeout(resolve, patience, { state: 'running' }); });
      return Promise.race([job, waited]).finally(() => clearTimeout(timer));
    },

    // For the owner only: signing in.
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
  };
}
