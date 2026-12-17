// Buttons and commands, no AI. This is the only place a sign-in code is taken or a reply is posted.
import { setTimeout as delay } from 'node:timers/promises';
import { XsiteError } from '../core/config.js';

const button = (text, data) => ({ text, callback_data: data });
const HELP = ['/tasks what is due', '/forums replies and new posts', '/drafts replies waiting for you',
  '/files get a file', '/refresh read xSiTe again', '/signin sign in to xSiTe', '/status'].join('\n');
export const COMMANDS = HELP.split('\n').map(line => {
  const [command, ...words] = line.slice(1).split(' ');
  return { command, description: words.join(' ') || 'Is the session still good?' };
});

const CODE_TIME = 3 * 60_000;
const short = text => text.length > 40 ? `${text.slice(0, 39)}…` : text;
const chunks = text => text.match(/[\s\S]{1,3800}/g) ?? [''];
const refreshWords = result => result.state === 'running' ? 'Still reading xSiTe. Ask /status in a few minutes.' :
  result.state === 'done' ? `Read xSiTe.${result.failedForums?.length ?
    ` Forums not read: ${result.failedForums.join(', ')}.` : ''}` :
  result.error === 'LOGIN_REQUIRED' ? 'xSiTe needs you to sign in: /signin' :
  result.error === 'WAITING_FOR_CODE' ? 'xSiTe needs your Authenticator code to sign in: /signin' :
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

  const signedIn = chat => say(chat, 'Signed in to xSiTe.', [[button('Refresh now', 'refresh')]]);

  async function signIn(chat) {
    await say(chat, 'Signing in to xSiTe...');
    const result = await xsite.login({});
    if (result.state === 'signed_in') return signedIn(chat);
    codeWanted = now() + CODE_TIME;
    await say(chat, `${result.message || 'SIT asks for a code.'}\n\nReply with the code. It is not kept.`);
  }

  async function showDrafts(chat) {
    const drafts = await xsite.drafts({});
    if (!drafts.length) return say(chat, 'No drafts waiting.');
    for (const draft of drafts) {
      const unsure = draft.state !== 'draft';
      await say(chat, [`${draft.module} / ${draft.topic}`, `Reply to ${draft.to}: ${draft.subject}`, '', draft.text,
        ...(unsure ? ['', '⚠ I could not confirm whether this was posted. Check the forum.'] : [])].join('\n'),
      [[...(unsure ? [] : [button('Post…', `ask|${draft.id}`)]), button('Discard', `drop|${draft.id}`)]]);
    }
  }

  async function refresh(chat) {
    await say(chat, 'Reading xSiTe, this takes some minutes...');
    await say(chat, refreshWords(await xsite.refresh({})));
  }

  const actions = {
    start: chat => say(chat, HELP),
    tasks: async chat => say(chat, await xsite.tasks({})),
    forums: async chat => say(chat, await xsite.activity({})),
    drafts: showDrafts,
    refresh,
    signin: signIn,
    status: async chat => {
      const { state, last, message } = await xsite.status({});
      await say(chat, `Session: ${state}.${message ? `\n${message}` : ''}${last ? `\nLast refresh: ${refreshWords(last)}` : ''}`,
        ['expired', 'none'].includes(state) ? [[button('Sign in', 'signin')]] : undefined);
    },
    files: async chat => {
      const names = await xsite.modules({});
      if (!names.length) return say(chat, 'Nothing downloaded yet. /refresh first.');
      await say(chat, 'Which module?', names.map(name => [button(short(name), `mod|${keep(name)}`)]));
    },
    async mod(chat, key) {
      const module = buttons.get(key);
      if (!module) return say(chat, 'That button is old. /files again.');
      const files = await xsite.files({ module });
      await say(chat, files.length ? `${module}: which file?` : `No files of ${module} are downloaded.`,
        [...files.slice(0, 60).map(file => [button(short(file), `get|${keep({ module, file })}`)]),
          [button('Download new files', `down|${key}`)]]);
    },
    async down(chat, key) {
      const module = buttons.get(key);
      if (!module) return say(chat, 'That button is old. /files again.');
      await say(chat, 'Downloading...');
      const done = await xsite.download({ module });
      await say(chat, done.map(entry => `${entry.name}: ${entry.added ?? 0} new`).join('\n') || 'Nothing matched.');
    },
    async get(chat, key) {
      const wanted = buttons.get(key);
      if (!wanted) return say(chat, 'That button is old. /files again.');
      const { name, data } = await xsite.file(wanted);
      await telegram('sendDocument', { chat_id: chat, document: { name, bytes: Buffer.from(data, 'base64') } });
    },
    // Posting takes two taps: this one only asks.
    ask: (chat, id) => say(chat, 'Post this to the forum under your name?',
      [[button('Yes, post it', `post|${id}`), button('No', 'x')]]),
    async post(chat, id) {
      await say(chat, 'Posting, do not tap again...');
      await xsite.post({ id });
      await say(chat, '✅ Posted.');
    },
    async drop(chat, id) {
      await xsite.discard({ id });
      await say(chat, 'Discarded.');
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
      if (!press) kind = text.startsWith('/') ? text.slice(1).split(/[\s@]/)[0] : 'start';
      const action = Object.hasOwn(actions, kind) ? actions[kind] : kind === 'x' ? null : actions.start;
      const once = `${kind}|${value}`;
      if (!action || busy.has(once)) return;
      busy.add(once);
      try {
        await action(chat, value);
      } finally {
        busy.delete(once);
      }
    } catch (error) {
      if (!(error instanceof XsiteError)) report(error);
      const words = error.code === 'LOGIN_REQUIRED' ? 'xSiTe needs you to sign in: /signin' :
        error instanceof XsiteError ? error.message : 'Something went wrong.';
      await say(chat, words).catch(report);
    }
  }

  // The morning message: proof the server is alive, and what needs you.
  async function digest(chat) {
    try {
      let result = await xsite.refresh({});
      // The list must come from the finished reading, not the one before it.
      for (let tries = 0; result.state === 'running' && tries < 60; tries += 1) {
        await pause();
        const { state, last } = await xsite.status({});
        if (state !== 'busy' && last) result = last;
      }
      await say(chat, refreshWords(result), ['LOGIN_REQUIRED', 'WAITING_FOR_CODE'].includes(result.error) ?
        [[button('Sign in', 'signin')]] : undefined);
      await say(chat, await xsite.tasks({}));
      await say(chat, await xsite.activity({}));
      const waiting = await xsite.drafts({});
      if (waiting.length) await say(chat, `${waiting.length} draft(s) waiting: /drafts`);
    } catch (error) {
      report(error);
      await say(chat, `Morning check failed: ${error.message}`);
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

  return { handle, digest, notices };
}

// Milliseconds until the next time it is `hour` o'clock in Singapore.
export function untilHour(hour, now = Date.now()) {
  const day = 86_400_000;
  const target = (hour - 8) * 3_600_000;
  return (((target - now) % day) + day) % day || day;
}
