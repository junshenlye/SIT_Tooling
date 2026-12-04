// Buttons only, no AI. Every step is carried in the button itself, so a restart loses nothing.
import { ORIGIN, BOOKING_PATH, RbsError } from '../core/config.js';
import { clock, minutes, TIMEZONE, today } from '../core/time.js';

const FIRST = 7 * 60;
const LAST = 22 * 60;
const END_OF_DAY = 23 * 60 + 30;
const SHOWN = 8;

const MESSAGES = {
  LOGIN_BLOCKED: 'SIT sign-in is blocked. Check it on the server before unlocking.',
  SERVER_UNREACHABLE: 'The RBS server is not answering. Use the website for now.',
  PORTAL_UNAVAILABLE: 'RBS is not answering. Try later or use the website.',
  BUSY: 'Busy with other requests. Try again in a minute.',
  TIMEOUT: 'RBS took too long. Try again.',
  INVALID_DATE: 'That date has passed. Start again.',
  INVALID_TIME: 'That time has passed. Start again.',
};

function nowMinutes(now) {
  return minutes(new Intl.DateTimeFormat('en-GB', {
    timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(now));
}
const nextHalfHour = now => Math.ceil(nowMinutes(now) / 30) * 30;
const compact = total => clock(total).replace(':', '');
const spread = (buttons, width) => Array.from({ length: Math.ceil(buttons.length / width) },
  (_, row) => buttons.slice(row * width, (row + 1) * width));
const button = (text, data) => ({ text, callback_data: data });
const rbsLink = { text: 'Book in RBS', url: ORIGIN + BOOKING_PATH };

const dayLabel = date => new Intl.DateTimeFormat('en-GB', {
  weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC',
}).format(new Date(`${date}T00:00:00Z`));

const menu = () => ({ text: 'Discussion rooms', rows: [
  [button('Free now (1h)', 'now'), button('Find a room', 'f')],
  [button('Day overview', 'o'), button('My bookings', 'b')],
] });

export function createBot({ telegram, rbs, userId, now = () => new Date(), report = () => {} }) {
  function dates(kind = 'f') {
    const start = Date.parse(`${today(now())}T00:00:00Z`);
    const days = Array.from({ length: 7 }, (_, i) => new Date(start + i * 86_400_000).toISOString().slice(0, 10));
    return { text: 'Which day?', rows: spread(days.map((date, i) =>
      button(i ? dayLabel(date) : 'Today', `${kind}|${date}`)), 2) };
  }

  function starts(date) {
    const first = date === today(now()) ? Math.max(FIRST, nextHalfHour(now())) : FIRST;
    const times = [];
    for (let time = first; time < LAST; time += 30) times.push(button(clock(time), `f|${date}|${compact(time)}`));
    return times.length ? { text: `${dayLabel(date)}: start time?`, rows: spread(times, 4) } :
      { text: 'Too late for today.', rows: [[button('Another day', 'f')]] };
  }

  const asTime = value => `${value.slice(0, 2)}:${value.slice(2)}`;
  const window = (date, start, length) =>
    ({ date, from: asTime(start), to: clock(minutes(asTime(start)) + Number(length)) });

  async function results(date, start, length, capacity) {
    const query = { ...window(date, start, length), capacity: Number(capacity) };
    const found = await rbs('find', query);
    const head = `${dayLabel(date)} ${query.from}-${query.to}`;
    const back = [button('Change', `f|${date}`), button('Menu', 'menu')];
    if (found.status === 'unverified') {
      return { text: `${head}\nCould not check any room. This does NOT mean they are all booked.`,
        rows: [[rbsLink], back] };
    }
    const lines = [head, found.rooms.length ? `${found.rooms.length} room(s) free` : 'No free room found.'];
    if (found.status === 'partial') lines.push('Incomplete: some rooms could not be checked.');
    if (found.rooms.length > SHOWN) lines.push(`Showing the first ${SHOWN}.`);
    const rows = found.rooms.slice(0, SHOWN).map(room => [button(`${room.room} (${room.capacity ?? '?'} seats)`,
      `r|${date}|${start}|${length}|${capacity}|${room.room}`)]);
    return { text: lines.join('\n'), rows: [...rows, back] };
  }

  // One picture of the whole day, to choose a room and time from.
  async function dayOverview(date) {
    const from = date === today(now()) ? Math.max(FIRST, nextHalfHour(now())) : FIRST;
    const back = [button('Another day', 'o'), button('Menu', 'menu')];
    if (from >= LAST) return { text: 'Too late for today.', rows: [back] };
    const result = await rbs('overview', { date, from: clock(from), to: clock(LAST) });
    const head = dayLabel(date);
    if (!result.image) {
      return { text: `${head}\nCould not check any room. This does NOT mean they are all booked.`,
        rows: [[rbsLink], back] };
    }
    const warning = result.status === 'partial' ? '\nIncomplete: yellow cells could not be read.' : '';
    return { photo: Buffer.from(result.image, 'base64'),
      text: `${head}: ${result.free_rooms} of ${result.room_count} rooms have free time.${warning}`,
      rows: [[button('Pick a time', `f|${date}`), rbsLink], back] };
  }

  async function room(date, start, length, capacity, code) {
    const from = asTime(start);
    const until = clock(Math.max(LAST, minutes(from) + Number(length)));
    const schedule = await rbs('schedule', { room: code, date, from, to: until });
    const free = schedule.slots.filter(slot => slot.status === 'available').map(slot => slot.from);
    return { text: `${schedule.room}, ${dayLabel(date)}\nFree half hours from ${from}:\n` +
      `${free.join(', ') || 'none'}\n\nNot reserved until you book it in RBS.`,
      rows: [[rbsLink], [button('Back', `f|${date}|${start}|${length}|${capacity}`), button('Menu', 'menu')]] };
  }

  async function freeNow() {
    const start = nextHalfHour(now());
    const length = Math.min(60, END_OF_DAY - start);
    if (length < 30) return { text: 'Too late for today.', rows: [[button('Another day', 'f')]] };
    return results(today(now()), compact(start), String(length), '0');
  }

  async function bookings() {
    const result = await rbs('bookings', { filter: 'upcoming' });
    // Purpose and booking numbers are left out: chat messages are stored by Telegram.
    const lines = result.bookings.map(b => `${b.date} ${b.time}\n${b.room} (${b.status})`);
    if (result.more_pages) lines.push('More in RBS.');
    return { text: lines.join('\n\n') || 'No upcoming bookings.', rows: [[button('Menu', 'menu')]] };
  }

  // Returns [needsRbs, screen builder].
  function route(data) {
    const [kind, ...args] = data.split('|');
    if (kind === 'now') return [true, freeNow];
    if (kind === 'b') return [true, bookings];
    if (kind === 'o') return args[0] ? [true, () => dayOverview(args[0])] : [false, () => dates('o')];
    if (kind === 'r' && args.length === 5) return [true, () => room(...args)];
    if (kind === 'f') {
      const [date, start, length, capacity] = args;
      if (!date) return [false, dates];
      if (!start) return [false, () => starts(date)];
      if (!length) {
        return [false, () => ({ text: 'How long?', rows: [[['30 min', 30], ['1 hour', 60], ['2 hours', 120]]
          .filter(([, mins]) => minutes(asTime(start)) + mins <= END_OF_DAY)
          .map(([label, mins]) => button(label, `f|${date}|${start}|${mins}`))] })];
      }
      if (!capacity) {
        return [false, () => ({ text: 'How many people?', rows: [[['Any', 0], ['4+', 4], ['6+', 6], ['8+', 8]]
          .map(([label, size]) => button(label, `f|${date}|${start}|${length}|${size}`))] })];
      }
      return [true, () => results(date, start, length, capacity)];
    }
    return [false, menu];
  }

  const markup = screen => ({ text: screen.text.slice(0, 4000), reply_markup: { inline_keyboard: screen.rows } });

  const latest = new Map(); // message_id -> the newest tap on it

  return async function handle(update) {
    const press = update.callback_query;
    const message = press?.message ?? update.message;
    const sender = (press ?? update.message)?.from;
    if (!message) return;
    // One owner. Everyone else gets no reply at all; the console says why, to help with setup.
    if (sender?.id !== userId) {
      report(new Error(`Ignored user ${sender?.id}: not TELEGRAM_USER_ID.`));
      return;
    }
    // Private chat only, so results never reach other people.
    if (message.chat?.type !== 'private') {
      if (update.message?.text?.startsWith('/')) {
        await telegram('sendMessage', { chat_id: message.chat.id,
          text: 'I only work in a private chat. Open my profile and tap Message.' });
      }
      return;
    }
    const chat_id = message.chat.id;
    if (press) await telegram('answerCallbackQuery', { callback_query_id: press.id }).catch(() => {});
    const command = update.message?.text?.trim().split(/[\s@]/)[0];
    const data = press?.data ?? { '/now': 'now', '/find': 'f', '/day': 'o', '/bookings': 'b' }[command] ?? 'menu';
    const [slow, build] = route(data);

    let message_id = press ? message.message_id : undefined;
    const turn = Symbol();
    if (message_id) latest.set(message_id, turn);
    // A newer tap owns the screen now, so a late answer is discarded.
    const stale = () => message_id && latest.has(message_id) && latest.get(message_id) !== turn;
    const show = async screen => {
      if (stale()) return;
      if (screen.photo) {
        await telegram('sendPhoto', { chat_id, photo: screen.photo, caption: screen.text });
      }
      if (message_id) {
        return telegram('editMessageText', { chat_id, message_id, ...markup(screen) }).catch(error => {
          if (!/message is not modified/i.test(error.message)) throw error;
        });
      }
      const sent = await telegram('sendMessage', { chat_id, ...markup(screen) });
      message_id = sent?.message_id;
      if (message_id) latest.set(message_id, turn);
    };
    try {
      if (slow) await show({ text: 'Checking RBS...', rows: [] });
      await show(await build());
    } catch (error) {
      if (!(error instanceof RbsError)) report(error);
      await show({ text: MESSAGES[error.code] ?? 'Something went wrong. Use the website if it persists.',
        rows: [[button('Menu', 'menu')]] }).catch(report);
    }
  };
}
