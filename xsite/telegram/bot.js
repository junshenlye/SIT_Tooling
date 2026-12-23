// Buttons and commands, no AI. This is the only place a sign-in code is taken.
import { setTimeout as delay } from 'node:timers/promises';
import { ORDER } from '../core/catalog.js';
import { XsiteError } from '../core/config.js';
import { when } from '../core/text.js';

const button = (text, data) => ({ text, callback_data: data });
export const COMMANDS = [
  { command: 'files', description: 'Your lecture notes, labs and briefs' },
  { command: 'xsite', description: 'Sign in or refresh xSiTe' },
];
const HELP = `${COMMANDS.map(({ command, description }) => `/${command}  ${description}`).join('\n')}\n\n` +
  'Or type what you want, like: week 5 lab';

const PAGE = 20;

const CODE_TIME = 3 * 60_000;
// The end of a name often tells two apart, so the middle is what goes.
const short = text => text.length > 40 ? `${text.slice(0, 22)}…${text.slice(-17)}` : text;
const OLD = 'That button has expired. Send /files, or type what you want.';
// What the server says to a model is not what the owner needs to read.
const PLAIN = {
  LOGIN_REQUIRED: 'Signed out. Tap Sign in.',
  WAITING_FOR_CODE: 'Signed out. Have your Authenticator code ready, then tap Sign in.',
  LOGIN_BLOCKED: 'Signed out, and sign-in is blocked. It has to be fixed on the server.',
};
const chunks = text => text.match(/[\s\S]{1,3800}/g) ?? [''];
const bullets = lines => lines.map(text => `• ${text}`).join('\n');
const refreshWords = result => result.state === 'running' ? 'xSiTe is taking very long. See /xsite later.' :
  result.state === 'done' ? `Read xSiTe.${result.problems?.length ? ` These did not work:\n${bullets(result.problems)}` : ''}` :
  result.error === 'LOGIN_REQUIRED' ? 'xSiTe needs you to sign in: /xsite' :
  result.error === 'WAITING_FOR_CODE' ? 'xSiTe needs your Authenticator code to sign in: /xsite' :
  `Refresh failed: ${result.message}`;

export function createBot({ telegram, xsite, userId, now = Date.now, report = () => {},
  pause = () => delay(30_000) }) {
  const buttons = new Map(); // Short keys, because a button holds only 64 bytes.
  let count = 0;
  const born = now().toString(36); // Buttons from before a restart must not mean something else.
  const keep = value => {
    const key = `${born}-${(++count).toString(36)}`;
    buttons.set(key, value);
    if (buttons.size > 500) buttons.delete(buttons.keys().next().value);
    return key;
  };
  let codeWanted = 0;

  const say = async (chat_id, text, rows) => {
    const parts = chunks(text);
    for (const [i, part] of parts.entries()) {
      await telegram('sendMessage', { chat_id, text: part,
        ...(rows && i === parts.length - 1 && { reply_markup: { inline_keyboard: rows } }) });
    }
  };

  // A menu replaces the message whose button was tapped, so browsing does not fill the chat.
  async function menu(chat, message, text, rows) {
    if (message === undefined) return say(chat, text, rows);
    await telegram('editMessageText', { chat_id: chat, message_id: message, text,
      reply_markup: { inline_keyboard: rows } }).catch(() => say(chat, text, rows));
  }
  const fileButton = entry => [button(short(entry.title), `get|${keep({ module: entry.module, file: entry.file })}`)];

  const signedIn = chat => say(chat, 'Signed in to xSiTe.', [[button('Refresh now', 'refresh')]]);

  async function signIn(chat) {
    await say(chat, 'Signing in to xSiTe...');
    const result = await xsite.login({});
    if (result.state === 'signed_in') return signedIn(chat);
    codeWanted = now() + CODE_TIME;
    await say(chat, `${result.message || 'SIT asks for a code.'}\n\nReply with the code. It is not kept.`);
  }

  // Said only after the message was sent, so a warning is never lost.
  const told = async problems => { if (problems?.length) await xsite.health({ told: problems }); };

  // Waits for a refresh that takes longer than one call.
  async function finished(result) {
    for (let tries = 0; result.state === 'running' && tries < 60; tries += 1) {
      await pause();
      const { state, last } = await xsite.status({});
      if (state !== 'busy' && last) result = last;
    }
    return result;
  }

  async function refresh(chat) {
    await say(chat, 'Reading xSiTe, this takes some minutes...');
    const result = await xsite.refresh({});
    if (result.state === 'running') await say(chat, 'Still reading. I will tell you when it is done.');
    const done = await finished(result);
    await say(chat, refreshWords(done));
    await told(done.problems);
  }

  const actions = {
    start: chat => say(chat, HELP),
    refresh,
    signin: signIn,
    async xsite(chat) {
      // Checking opens a browser and loads xSiTe, which takes a while, so say something first.
      const waiting = (await telegram('sendMessage', { chat_id: chat, text: 'Checking xSiTe…' }))?.message_id;
      const { state, last, message, error, health, auto } = await xsite.status({}).catch(async error => {
        if (waiting) await telegram('deleteMessage', { chat_id: chat, message_id: waiting }).catch(() => {});
        throw error;
      });
      const words = { active: 'Signed in.', renewed: 'Signed in.', busy: 'Busy reading or signing in.',
        none: 'Not signed in.', expired: 'Signed out.' }[state] ?? `Session: ${state}.`;
      const out = ['none', 'expired'].includes(state);
      const taken = health?.split('\n').find(text => text.startsWith('Last full reading'));
      const read = out ? `${taken ? `\n${taken}` : ''}\nYour saved files still work: /files` : health ? `\n\n${health}` : !last ? '' :
        last.state === 'done' ? `\nLast read: ${when(last.at)}` : `\n${refreshWords(last)}`;
      await menu(chat, waiting, `xSiTe: ${auto ? 'Signed out for now. It signs in by itself when there is something to read.' : PLAIN[error] ?? words + (message ? `\n${message}` : '')}${read}`,
        state === 'busy' ? [] : [[out && !auto ? button('Sign in', 'signin') : button('Refresh', 'refresh')]]);
    },
    async files(chat, _, message) {
      const { saved, recent, modules } = await xsite.shelf({});
      const rows = [
        ...(saved.length ? [[button(`⭐ Saved (${saved.length})`, 'list|saved')]] : []),
        ...(recent.length ? [[button('🕘 Recent', 'list|recent')]] : []),
        ...modules.map(entry => [button(short(entry.label), `mod|${keep(entry)}`)]),
      ];
      await menu(chat, message, rows.length ? 'Your files' :
        'No files yet. Ask Claude to download a module, then try again.', rows);
    },
    // Words instead of a command: the files they fit.
    async find(chat, words) {
      const found = await xsite.find({ query: words });
      if (!found.total) {
        return say(chat, /^(hi|hello|hey|help|thanks|thank you|ok|start)\b/i.test(words) ? HELP :
          `No file matches "${short(words)}". I only find files: ask Claude questions.\n\n${HELP}`);
      }
      const more = found.total > found.files.length ? `\nShowing ${found.files.length} of ${found.total}. Add a word to narrow it.` : '';
      await say(chat, `${found.loose ? 'No exact match. Closest:' : 'Tap one to get it:'}${more}`, found.files.map(fileButton));
    },
    async list(chat, which, message) {
      const found = (await xsite.shelf({}))[which === 'saved' ? 'saved' : 'recent'];
      await menu(chat, message, which === 'saved' ? '⭐ Saved' : '🕘 Recent',
        [...found.slice(0, 40).map(fileButton), [button('‹ Back', 'files')]]);
    },
    async mod(chat, key, message) {
      const entry = buttons.get(key);
      if (!entry) return say(chat, OLD);
      const files = await xsite.catalog({ module: entry.module });
      const rows = ORDER.map(category => [category, files.filter(file => file.category === category).length])
        .filter(([, count]) => count)
        .map(([category, count]) => [button(`${category} (${count})`, `cat|${keep({ ...entry, key, category, from: 0 })}`)]);
      await menu(chat, message, entry.label,
        [...rows, [button('‹ Back', 'files'), button('Check for new files', `down|${key}`)]]);
    },
    async cat(chat, key, message) {
      const entry = buttons.get(key);
      if (!entry) return say(chat, OLD);
      const files = (await xsite.catalog({ module: entry.module }))
        .filter(file => file.category === entry.category);
      const page = files.slice(entry.from, entry.from + PAGE);
      const turn = (text, from) => button(text, `cat|${keep({ ...entry, from })}`);
      await menu(chat, message, `${entry.label}\n${entry.category}`, [
        ...page.map(file => fileButton({ module: entry.module, ...file })),
        [button('‹ Back', `mod|${entry.key}`),
          ...(entry.from ? [turn('Previous', entry.from - PAGE)] : []),
          ...(entry.from + PAGE < files.length ? [turn('More', entry.from + PAGE)] : [])],
      ]);
    },
    async down(chat, key) {
      const entry = buttons.get(key);
      if (!entry) return say(chat, OLD);
      await say(chat, 'Checking xSiTe for new files...');
      const done = await xsite.download({ module: entry.module });
      await say(chat, done.map(({ state, added, failed = [] }) => state !== 'ok' ? 'Could not read the files. Try again later.' :
        `${added ? `${added} new file${added === 1 ? '' : 's'}.` : 'No new files.'}` +
        `${failed.length ? ` ${failed.length} could not be downloaded.` : ''}`).join('\n') || 'This module is closed.');
    },
    async get(chat, key) {
      const wanted = buttons.get(key);
      if (!wanted) return say(chat, OLD);
      const { name, data } = await xsite.file(wanted);
      await telegram('sendDocument', { chat_id: chat, document: { name, bytes: Buffer.from(data, 'base64') } });
    },
  };

  const busy = new Set();
  async function handle(update) {
    const press = update.callback_query;
    const message = press?.message ?? update.message;
    const sender = (press ?? update.message)?.from;
    if (!message) return;
    // One owner. Everyone else gets no reply at all.
    if (sender?.id !== userId) return report(new Error(`Ignored user ${sender?.id}: not TELEGRAM_USER_ID.`));
    if (message.chat?.type !== 'private') return;
    const chat = message.chat.id;
    if (press) await telegram('answerCallbackQuery', { callback_query_id: press.id }).catch(() => {});
    const text = update.message?.text?.trim() ?? '';
    let [kind, value] = press ? press.data.split('|') : [];
    try {
      const digits = text.replace(/\s/g, '');
      const wanted = codeWanted > now();
      // Six digits are a code even when none is wanted, and never stay in the chat. Four may be a module, like 1103.
      if (!press && /^\d+$/.test(digits) && digits.length <= 10 && digits.length >= (wanted ? 4 : 6)) {
        codeWanted = 0;
        await telegram('deleteMessage', { chat_id: chat, message_id: message.message_id }).catch(() => {});
        try {
          if (!wanted) throw new XsiteError('NO_CODE_WANTED', 'No sign-in is waiting for a code.');
          await xsite.code({ code: digits });
        } catch (error) {
          if (!(error instanceof XsiteError)) throw error;
          return await say(chat, error.message, [[button('Sign in', 'signin')]]);
        }
        return await signedIn(chat);
      }
      if (!press && text.startsWith('/')) kind = text.slice(1).split(/[\s@]/)[0];
      else if (!press) [kind, value] = text ? ['find', text] : ['start'];
      const action = Object.hasOwn(actions, kind) ? actions[kind] : kind === 'x' ? null : actions.start;
      const once = `${kind}|${value}`;
      if (!action || busy.has(once)) return;
      busy.add(once);
      try {
        await action(chat, value, press && message.message_id);
      } finally {
        busy.delete(once);
      }
    } catch (error) {
      if (!(error instanceof XsiteError)) report(error);
      const words = PLAIN[error.code] ?? (error instanceof XsiteError ? error.message : 'Something went wrong.');
      await say(chat, words, ['LOGIN_REQUIRED', 'WAITING_FOR_CODE'].includes(error.code) ?
        [[button('Sign in', 'signin')]] : undefined).catch(report);
    }
  }

  // The daily reading of xSiTe. It says nothing unless it needs you or something newly stopped working. On Mondays it
  // says that it works, so that silence for over a week means something is wrong.
  async function daily(chat) {
    try {
      const result = await finished(await xsite.refresh({}));
      if (result.state === 'done') {
        if (result.fresh?.length) {
          await say(chat, `xSiTe was read, but this stopped working:\n${bullets(result.fresh)}`);
          await told(result.fresh);
        } else if (new Date(now() + 8 * 3_600_000).getUTCDay() === 1) await say(chat, `Weekly check. ${await xsite.health({})}`);
        return;
      }
      await say(chat, refreshWords(result), ['LOGIN_REQUIRED', 'WAITING_FOR_CODE'].includes(result.error) ?
        [[button('Sign in', 'signin')]] : undefined);
    } catch (error) {
      report(error);
      await say(chat, `The daily xSiTe check failed: ${error.message}`);
    }
  }

  // A message from the server's automatic sign-in. Acknowledged after sending, so it is not lost.
  let noticed;
  async function notices(chat) {
    const found = await xsite.notice({});
    if (!found) return;
    if (found.id !== noticed) {
      await say(chat, found.text, found.signIn ? [[button('Sign in', 'signin')]] : undefined);
      noticed = found.id;
    }
    await xsite.notice({ seen: found.id });
  }

  return { handle, daily, notices };
}

// Milliseconds until the next time it is `hour` o'clock in Singapore.
export function untilHour(hour, now = Date.now()) {
  const day = 86_400_000;
  const target = (hour - 8) * 3_600_000;
  return (((target - now) % day) + day) % day || day;
}
