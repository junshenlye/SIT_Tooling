// Decides which bot an update belongs to. It knows command names and button prefixes, nothing else.
export const COMMANDS = [
  ['book', 'Book a room, court or table'], ['room', 'Free discussion rooms'], ['badminton', 'Free badminton courts'],
  ['pool', 'Free pool tables'], ['tennis', 'Free tennis courts'], ['sports', 'All sports and recreation'],
  ['booking', 'My upcoming bookings'],
  ['todo', 'xSiTe: what is due, and what it needs'],
  ['files', 'xSiTe: your lecture notes, labs and briefs'], ['xsite', 'xSiTe: sign in or refresh'],
  ['clear', 'Empty this chat'],
].map(([command, description]) => ({ command, description }));

const XSITE_COMMANDS = new Set(['todo', 'files', 'xsite', 'clear']);
const RBS_COMMANDS = new Set(['book', 'room', 'badminton', 'pool', 'tennis', 'sports', 'booking', 'bookings']);
// Every other button belongs to the booking bot.
const XSITE_BUTTONS = new Set(['refresh', 'signin', 'files', 'list', 'mod', 'cat', 'get', 'down', 'pick', 'older', 'hearts', 'heart',
  'todo', 'tick', 'ticked', 'addto', 'unadd']);

export const HELP = ['Booking', ...COMMANDS.slice(0, 7).map(c => `/${c.command}  ${c.description}`), '', 'xSiTe',
  ...COMMANDS.slice(7).map(c => `/${c.command}  ${c.description.replace('xSiTe: ', '')}`),
  '', 'Or type what you want, like: week 5 lab', 'Or send a lecture transcript (.vtt) with a caption, like: 1103 week 5 lecture'].join('\n');

export function route(update) {
  const press = update.callback_query;
  if (press) return XSITE_BUTTONS.has(String(press.data).split('|')[0]) ? 'xsite' : 'rbs';
  if (update.message?.document) return 'xsite'; // A lecture transcript, whatever its caption says.
  const text = update.message?.text?.trim() ?? '';
  // A sign-in code. Only the xSiTe bot ever asks for one.
  if (/^[\d\s]{4,14}$/.test(text)) return 'xsite';
  const command = text.startsWith('/') ? text.slice(1).split(/[\s@]/)[0] : '';
  if (XSITE_COMMANDS.has(command)) return 'xsite';
  if (RBS_COMMANDS.has(command)) return 'rbs';
  if (text && !text.startsWith('/')) return 'xsite'; // Words: xSiTe finds files by them.
  return 'help';
}

export function createRouter({ telegram, forward, userId, report }) {
  return async function handle(update) {
    const press = update.callback_query;
    const message = press?.message ?? update.message;
    if (!message) return;
    // One owner, private chat. Each bot checks this again.
    if ((press ?? update.message).from?.id !== userId || message.chat?.type !== 'private') return;
    const to = route(update);
    if (to === 'help') return telegram('sendMessage', { chat_id: message.chat.id, text: HELP });
    try {
      // Sent once. A repeated update could be a repeated booking or forum post.
      await forward(to, update);
    } catch (error) {
      // Never log the update: it can hold a sign-in code.
      report(new Error(`Could not reach the ${to} bot: ${error.message}`));
      if (press) await telegram('answerCallbackQuery', { callback_query_id: press.id }).catch(() => {});
      await telegram('sendMessage', { chat_id: message.chat.id,
        text: `The ${to === 'rbs' ? 'booking' : 'xSiTe'} part is not answering. Try again in a minute.` });
    }
  };
}
