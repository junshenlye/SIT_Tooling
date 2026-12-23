// Signing in again by itself when the session has expired. Off unless XSITE_AUTO_SIGNIN=1 is in the env file.
// A model can cause a call here, so the rules are strict: one password attempt for each expired session, and
// anything that needs the person waits for the person. A code is never asked for or typed here.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseEnv } from 'node:util';
import { AUTO_FILE, ENV_FILE, XsiteError } from './config.js';
import { login as signIn } from './session.js';

const GAP = 30 * 60_000; // Between attempts, even when each new session expires at once.
const RETRY = 15 * 60_000; // After a failure that came before the password was typed.
const STEP_WAIT = 30_000; // Nobody is watching, so there is no point waiting long for a second step.
const BEFORE_PASSWORD = new Set(['PORTAL_UNAVAILABLE', 'BROWSER_FAILED']);

const AGAIN = 'Never ask for their password or code.';
const failures = {
  code: () => new XsiteError('WAITING_FOR_CODE', 'Waiting for your code on Telegram. xSiTe signed you out and SIT ' +
    'wants an Authenticator code: tap Sign in on the message from the xSiTe bot (or send /xsite), reply there ' +
    `with the code, then try this again. If you are a model: tell the user this. ${AGAIN}`),
  blocked: () => new XsiteError('LOGIN_BLOCKED', 'xSiTe signed you out and sign-in is blocked. The xSiTe bot on ' +
    'Telegram says why. Trying again will not help.'),
  person: () => new XsiteError('LOGIN_REQUIRED', 'xSiTe signed you out and the automatic sign-in could not finish. ' +
    `It will not try again by itself: send /xsite to the xSiTe bot. ${AGAIN}`),
  unavailable: () => new XsiteError('PORTAL_UNAVAILABLE', 'xSiTe signed you out and SIT could not be reached to ' +
    'sign in again. Try later.'),
  soon: () => new XsiteError('LOGIN_REQUIRED', 'xSiTe signed you out again soon after the last automatic sign-in, ' +
    `so it is not trying again yet. Send /xsite to the xSiTe bot, or try later. ${AGAIN}`),
};

const outcomeOf = error => error.code === 'NEEDS_CODE' ? 'code' : error.code === 'LOGIN_BLOCKED' ? 'blocked' :
  BEFORE_PASSWORD.has(error.code) ? 'unavailable' : 'person';

// What the owner is told on Telegram. Nothing from the sign-in page goes into these.
const notices = {
  code: () => ({ signIn: true,
    text: 'xSiTe signed you out, and SIT wants an Authenticator code to sign in again.\nTap Sign in when your code is ready.' }),
  person: () => ({ signIn: true, text: 'xSiTe signed you out, and the automatic sign-in could not finish.' }),
  // These messages are the fixed ones from core/login.js.
  blocked: error => ({ signIn: false, text: `xSiTe signed you out, and sign-in is blocked. ${error.message}` }),
};

export function createAutoSignIn({ login = signIn, file = AUTO_FILE, envFile = ENV_FILE, now = Date.now } = {}) {
  async function load() {
    try {
      return JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      // Without this file there is no telling whether an attempt was already made.
      throw new XsiteError('LOGIN_REQUIRED', `The automatic sign-in state file is unreadable. Delete ${file}, or send /xsite.`);
    }
  }

  async function save(state) {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(`${file}.new`, JSON.stringify(state), { mode: 0o600 });
    await rename(`${file}.new`, file);
  }

  let flight;
  async function attempt(session) {
    const last = await load();
    if (last) {
      const unavailable = last.outcome === 'unavailable';
      if (last.session === session && !unavailable && last.outcome !== 'signed_in') {
        throw (failures[last.outcome] ?? failures.person)();
      }
      if (now() - last.at < (unavailable ? RETRY : GAP)) throw (unavailable ? failures.unavailable : failures.soon)();
    }
    const at = now();
    // Written before the password is used, so a crash cannot cause a second attempt.
    await save({ session, at, outcome: 'person' });
    try {
      await login({ stepTimeout: STEP_WAIT, askCode: () => { throw new XsiteError('NEEDS_CODE', 'SIT wants a code.'); } });
    } catch (error) {
      const outcome = outcomeOf(error);
      const notice = notices[outcome]?.(error);
      await save({ session, at, outcome, ...(notice && { notice: { id: randomUUID(), ...notice } }) });
      throw failures[outcome]();
    }
    await save({ session, at, outcome: 'signed_in' });
  }

  return {
    async enabled() {
      try {
        return parseEnv(await readFile(envFile, 'utf8')).XSITE_AUTO_SIGNIN === '1';
      } catch {
        return false;
      }
    },

    // Why the last attempt for this session ended without a sign-in and needs the owner, or null. Attempts nothing.
    async stuck(expired = null) {
      try {
        const last = await load();
        return last && last.session === expired && !['signed_in', 'unavailable'].includes(last.outcome) ?
          (failures[last.outcome] ?? failures.person)() : null;
      } catch (error) {
        return error;
      }
    },

    // Resolves once signed in again; otherwise throws what the caller should be told.
    // `expired` is when the expired session was signed in, which is what tells one session from the next.
    signIn(expired = null) {
      flight ??= attempt(expired).finally(() => { flight = undefined; });
      return flight;
    },

    // The message waiting for the owner, or null. `seen` marks it delivered.
    async notice(seen) {
      const state = await load().catch(() => null);
      if (!state?.notice) return null;
      if (state.notice.id !== seen) return state.notice;
      const { notice, ...rest } = state;
      await save(rest);
      return null;
    },

    // You signed in yourself, so a message asking you to is out of date.
    async dismiss() {
      const state = await load().catch(() => null);
      if (state?.notice) await this.notice(state.notice.id);
    },
  };
}
