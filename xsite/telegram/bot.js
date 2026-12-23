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
const short = text => text.length > 40 ? `${text.slice(0, 39)}…` : text;
const chunks = text => text.match(/[\s\S]{1,3800}/g) ?? [''];
const bullets = lines => lines.map(text => `• ${text}`).join('\n');
const refreshWords = result => result.state === 'running' ? 'Still reading xSiTe. Check /xsite in a few minutes.' :
  result.state === 'done' ? `Read xSiTe.${result.problems?.length ? ` These did not work:\n${bullets(result.problems)}` : ''}` :
  result.error === 'LOGIN_REQUIRED' ? 'xSiTe needs you to sign in: /xsite' :
  result.error === 'WAITING_FOR_CODE' ? 'xSiTe needs your Authenticator code to sign in: /xsite' :
  `Refresh failed: ${result.message}`;

export function createBot({ telegram, xsite, userId, now = Date.now, report = () => {},
  pause = () => delay(30_000) }) {
  const buttons = new Map(); // Short keys, because a button holds only 64 bytes.
  let count = 0;
  const keep = value => {
    const key = (++count).toString(36);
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

  async function refresh(chat) {
    await say(chat, 'Reading xSiTe, this takes some minutes...');
    await say(chat, refreshWords(await xsite.refresh({})));
  }

  const actions = {
    start: chat => say(chat, HELP),
    refresh,
    signin: signIn,
    async xsite(chat) {
      // Checking opens a browser and loads xSiTe, which takes a while, so say something first.
      const waiting = (await telegram('sendMessage', { chat_id: chat, text: 'Checking xSiTe…' }))?.message_id;
      const { state, last, message, health } = await xsite.status({}).catch(async error => {
        if (waiting) await telegram('deleteMessage', { chat_id: chat, message_id: waiting }).catch(() => {});
        throw error;
      });
      const words = { active: 'Signed in.', renewed: 'Signed in.', busy: 'Busy reading or signing in.',
        none: 'Not signed in.', expired: 'Signed out.' }[state] ?? `Session: ${state}.`;
      const read = health ? `\n\n${health}` : !last ? '' :
        last.state === 'done' ? `\nLast read: ${when(last.at)}` : `\n${refreshWords(last)}`;
      await menu(chat, waiting, `xSiTe: ${words}${message ? `\n${message}` : ''}${read}`,
        [[button('Sign in', 'signin'), button('Refresh', 'refresh')]]);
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
      await say(chat, found.length ? 'Tap one to get it:' : `No file matches "${short(words)}".\n\n${HELP}`,
        found.length ? found.map(fileButton) : undefined);
    },
    async list(chat, which, message) {
      const found = (await xsite.shelf({}))[which === 'saved' ? 'saved' : 'recent'];
      await menu(chat, message, which === 'saved' ? '⭐ Saved' : '🕘 Recent',
        [...found.slice(0, 40).map(fileButton), [button('‹ Back', 'files')]]);
    },
    async mod(chat, key, message) {
      const entry = buttons.get(key);
      if (!entry) return say(chat, 'That button is old. /files again.');
      const files = await xsite.catalog({ module: entry.module });
      const rows = ORDER.map(category => [category, files.filter(file => file.category === category).length])
        .filter(([, count]) => count)
        .map(([category, count]) => [button(`${category} (${count})`, `cat|${keep({ ...entry, key, category, from: 0 })}`)]);
      await menu(chat, message, entry.label,
        [...rows, [button('‹ Back', 'files'), button('Check for new files', `down|${key}`)]]);
    },
    async cat(chat, key, message) {
      const entry = buttons.get(key);
      if (!entry) return say(chat, 'That button is old. /files again.');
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
      if (!entry) return say(chat, 'That button is old. /files again.');
      await say(chat, 'Checking xSiTe for new files...');
      const done = await xsite.download({ module: entry.module });
      await say(chat, done.map(found => `${found.name}: ${found.added ?? 0} new`).join('\n') || 'Nothing matched.');
    },
    async get(chat, key) {
      const wanted = buttons.get(key);
      if (!wanted) return say(chat, 'That button is old. /files again.');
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
      if (!press && codeWanted > now() && /^\d{4,10}$/.test(text)) {
        codeWanted = 0;
        await telegram('deleteMessage', { chat_id: chat, message_id: message.message_id }).catch(() => {});
        await xsite.code({ code: text });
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
      const words = error.code === 'LOGIN_REQUIRED' ? 'xSiTe needs you to sign in: /xsite' :
        error instanceof XsiteError ? error.message : 'Something went wrong.';
      await say(chat, words).catch(report);
    }
  }

  // The daily reading of xSiTe. It says nothing unless it needs you or something newly stopped working. On Mondays it
  // says that it works, so that silence for over a week means something is wrong.
  async function daily(chat) {
    try {
      let result = await xsite.refresh({});
      for (let tries = 0; result.state === 'running' && tries < 60; tries += 1) {
        await pause();
        const { state, last } = await xsite.status({});
        if (state !== 'busy' && last) result = last;
      }
      if (result.state === 'done') {
        if (result.fresh?.length) await say(chat, `xSiTe was read, but this stopped working:\n${bullets(result.fresh)}`);
        else if (new Date(now() + 8 * 3_600_000).getUTCDay() === 1) await say(chat, `Weekly check. ${await xsite.health({})}`);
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
  let told;
  async function notices(chat) {
    const found = await xsite.notice({});
    if (!found) return;
    if (found.id !== told) {
      await say(chat, found.text, found.signIn ? [[button('Sign in', 'signin')]] : undefined);
      told = found.id;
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
