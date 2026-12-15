// Sign-in and sync from your phone. This is the only place a sign-in code is taken.
import { XsiteError } from '../core/config.js';

const button = (text, data) => ({ text, callback_data: data });
const HELP = '/signin sign in to xSiTe\n/sync fetch xSiTe again\n/status is the session still good?';
export const COMMANDS = HELP.split('\n').map(line => {
  const [command, ...words] = line.slice(1).split(' ');
  return { command, description: words.join(' ') };
});

const CODE_TIME = 3 * 60_000;
const syncWords = result => result.state === 'running' ? 'Still syncing. Ask /status in a few minutes.' :
  result.state === 'done' ? `Synced ${result.modules} module(s), ${result.newFiles} new file(s).` +
    (result.problems.length ? `\nNot fully read:\n${result.problems.join('\n')}` : '') :
  result.error === 'LOGIN_REQUIRED' ? 'xSiTe needs you to sign in: /signin' : `Sync failed: ${result.message}`;

export function createBot({ telegram, xsite, userId, now = Date.now, report = () => {} }) {
  const say = (chat_id, text, rows) => telegram('sendMessage', { chat_id, text: text.slice(0, 4000),
    ...(rows && { reply_markup: { inline_keyboard: rows } }) });
  let codeWanted = 0;

  const signedIn = chat => say(chat, 'Signed in to xSiTe.', [[button('Sync now', 'sync')]]);

  const actions = {
    start: chat => say(chat, HELP),
    async signin(chat) {
      await say(chat, 'Signing in to xSiTe...');
      const result = await xsite.login({});
      if (result.state === 'signed_in') return signedIn(chat);
      codeWanted = now() + CODE_TIME;
      await say(chat, `${result.message || 'SIT asks for a code.'}\n\nReply with the code. It is not kept.`);
    },
    async sync(chat) {
      await say(chat, 'Fetching xSiTe, this takes some minutes...');
      await say(chat, syncWords(await xsite.sync({})));
    },
    async status(chat) {
      const { state, last } = await xsite.status({});
      await say(chat, `Session: ${state}.${last ? `\nLast sync: ${syncWords(last)}` : ''}`,
        ['expired', 'none'].includes(state) ? [[button('Sign in', 'signin')]] : undefined);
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
    try {
      if (!press && codeWanted > now() && /^\d{4,10}$/.test(text)) {
        codeWanted = 0;
        await telegram('deleteMessage', { chat_id: chat, message_id: message.message_id }).catch(() => {});
        await xsite.code({ code: text });
        return await signedIn(chat);
      }
      const kind = press ? press.data : text.startsWith('/') ? text.slice(1).split(/[\s@]/)[0] : 'start';
      const action = Object.hasOwn(actions, kind) ? kind : 'start';
      if (busy.has(action)) return;
      busy.add(action);
      try {
        await actions[action](chat);
      } finally {
        busy.delete(action);
      }
    } catch (error) {
      if (!(error instanceof XsiteError)) report(error);
      const words = error.code === 'LOGIN_REQUIRED' ? 'xSiTe needs you to sign in: /signin' :
        error instanceof XsiteError ? error.message : 'Something went wrong.';
      await say(chat, words).catch(report);
    }
  }

  return { handle };
}
