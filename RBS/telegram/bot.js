// Buttons only, no AI: day -> picture of a building -> room -> start -> length.
// Every step is carried in the button itself, so a restart loses nothing.
import { ORIGIN, BOOKING_PATH, RbsError } from '../core/config.js';
import { shortNames } from '../core/overview.js';
import { clock, minutes, TIMEZONE, today } from '../core/time.js';

const FIRST = 7 * 60;
const LAST = 22 * 60;
const FRESH_MS = 5 * 60_000; // How long one reading of a day is reused while choosing.
const LENGTHS = [[30, '30 min'], [60, '1 h'], [90, '1.5 h'], [120, '2 h']];
const PERIODS = [['Morning', 0], ['Afternoon', 12 * 60], ['Evening', 17 * 60]];
const MAX_ROOMS = 90; // Telegram refuses a keyboard of more than about 100 buttons.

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
const compact = time => time.replace(':', '');
const asTime = value => `${value.slice(0, 2)}:${value.slice(2)}`;
const spread = (buttons, width) => Array.from({ length: Math.ceil(buttons.length / width) },
  (_, row) => buttons.slice(row * width, (row + 1) * width));
const button = (text, data) => ({ text, callback_data: data });
const rbsLink = { text: 'Book in RBS', url: ORIGIN + BOOKING_PATH };
const daysButton = button('« Days', 'menu');

const dayLabel = date => new Intl.DateTimeFormat('en-GB', {
  weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC',
}).format(new Date(`${date}T00:00:00Z`));

// Would booking cells [at, at + count) strand a single free half hour against another booking?
// ASSUMPTION: RBS refuses this. Its exact rule has not been observed, so such choices are marked, not hidden.
const leavesGap = (cells, at, count) =>
  (cells[at - 1] === 'free' && cells[at - 2] === 'taken') ||
  (cells[at + count] === 'free' && cells[at + count + 1] === 'taken');

function freeRanges(starts) {
  const ranges = [];
  for (const start of starts) {
    const end = clock(minutes(start) + 30);
    if (ranges.at(-1)?.[1] === start) ranges.at(-1)[1] = end;
    else ranges.push([start, end]);
  }
  return ranges.map(range => range.join('–')).join(', ');
}

export function createBot({ telegram, rbs, userId, now = () => new Date(), report = () => {} }) {
  const readings = new Map(); // date -> { result, at }

  const firstTime = date => date === today(now()) ? Math.max(FIRST, nextHalfHour(now())) : FIRST;
  const fresh = date => {
    const reading = readings.get(date);
    return reading && now() - reading.at < FRESH_MS ? reading.result : undefined;
  };

  async function read(date) {
    const cached = fresh(date);
    if (cached) return cached;
    const result = await rbs('overview', { date, from: clock(firstTime(date)), to: clock(LAST) });
    if (result.status !== 'unverified') readings.set(date, { result, at: now() });
    return result;
  }

  // Start times still ahead at which this room is free.
  const freeStarts = (result, room) => result.starts.filter((start, i) =>
    room.cells[i] === 'free' && minutes(start) >= firstTime(result.date));

  function home() {
    const first = Date.parse(`${today(now())}T00:00:00Z`);
    const days = Array.from({ length: 7 }, (_, i) => new Date(first + i * 86_400_000).toISOString().slice(0, 10));
    const buttons = days.map((date, i) => button(i ? dayLabel(date) : 'Today', `d|${date}`));
    // After the last slot, today is not worth a button.
    if (firstTime(days[0]) >= LAST) buttons.shift();
    return { text: 'Find a discussion room. Which day?',
      rows: [...spread(buttons, 3), [button('My bookings', 'my')]] };
  }

  // The picture of one building, with a button for each of its rooms that still has time.
  async function day(date, wanted) {
    if (firstTime(date) >= LAST) return { text: 'Too late for today.', rows: [[daysButton]] };
    const result = await read(date);
    if (!result.images?.length) {
      return { text: `${dayLabel(date)}\nCould not check any room. This does NOT mean they are all booked.`,
        rows: [[rbsLink], [daysButton]] };
    }
    const open = building => result.rooms.filter(room => room.building === building &&
      freeStarts(result, room).length);
    const buildings = result.images.map(image => image.building);
    const building = buildings.includes(wanted) ? wanted : buildings.find(name => open(name).length) ?? buildings[0];
    const all = result.rooms.filter(room => room.building === building);
    const names = shortNames(all);
    const free = open(building);
    const lines = [`${dayLabel(date)} · ${building}: ` +
      (free.length ? `${free.length} of ${all.length} rooms have free time. Tap one.` : 'no free time.')];
    if (result.status === 'partial') lines.push('Incomplete: some rooms or times could not be read.');
    const tabs = buildings.length > 1 ? spread(buildings.map(name =>
      button(name === building ? `• ${name} •` : name, `d|${date}|${name}`)), 5) : [];
    const rooms = free.slice(0, MAX_ROOMS).map(room => button(names[all.indexOf(room)], `r|${date}|${room.room}`));
    return {
      photo: Buffer.from(result.images[buildings.indexOf(building)].image, 'base64'),
      text: lines.join('\n'),
      rows: [...tabs, ...spread(rooms, 4), [daysButton, button('Refresh', `u|${date}|${building}`), rbsLink]],
    };
  }

  // Looks the room up in the reading; `gone` is the screen to show if it is no longer there.
  async function pick(date, code) {
    const result = await read(date);
    const room = result.rooms?.find(entry => entry.room === code);
    const gone = { text: 'That is no longer free, or could not be read.',
      rows: [[button('See the day', `d|${date}`), daysButton]] };
    return { result, room, starts: room ? freeStarts(result, room) : [], gone };
  }

  const title = (room, date) => `${room.room} · ${room.capacity ?? '?'} seats\n${dayLabel(date)}`;

  // Start times, one part of the day at a time so the keyboard stays small.
  async function room(date, code, wanted) {
    const { room, starts, gone } = await pick(date, code);
    if (!starts.length) return gone;
    const periods = PERIODS.map(([label, from], i) => ({ label, index: String(i),
      starts: starts.filter(start => minutes(start) >= from && minutes(start) < (PERIODS[i + 1]?.[1] ?? LAST)),
    })).filter(period => period.starts.length);
    const shown = periods.find(period => period.index === wanted) ?? periods[0];
    const tabs = periods.length > 1 ? [periods.map(period => button(
      period === shown ? `• ${period.label} •` : period.label, `r|${date}|${code}|${period.index}`))] : [];
    return {
      text: `${title(room, date)}\nFree: ${freeRanges(starts)}\n\nStart time?`,
      rows: [...tabs, ...spread(shown.starts.map(start => button(start, `t|${date}|${code}|${compact(start)}`)), 5),
        [button('« Rooms', `d|${date}|${room.building}`), daysButton]],
    };
  }

  // Lengths that fit in the free time from this start.
  function fitting(result, room, start) {
    const at = result.starts.indexOf(start);
    return LENGTHS.filter(([length]) => {
      const cells = room.cells.slice(at, at + length / 30);
      return cells.length === length / 30 && cells.every(cell => cell === 'free');
    }).map(([length, label]) => ({ length, label, gap: leavesGap(room.cells, at, length / 30) }));
  }

  const GAP_NOTE = '⚠ leaves a lone 30-minute gap, which RBS may refuse.';

  async function lengths(date, code, value) {
    const start = asTime(value);
    const { result, room, starts, gone } = await pick(date, code);
    if (!starts.includes(start)) return gone;
    const choices = fitting(result, room, start);
    return {
      text: `${title(room, date)}, from ${start}\n\nHow long?` +
        (choices.some(choice => choice.gap) ? `\n${GAP_NOTE}` : ''),
      rows: [choices.map(choice => button(`${choice.gap ? '⚠ ' : ''}${choice.label}`,
        `l|${date}|${code}|${value}|${choice.length}`)),
      [button('« Times', `r|${date}|${code}`), daysButton]],
    };
  }

  async function summary(date, code, value, length) {
    const start = asTime(value);
    const { result, room, starts, gone } = await pick(date, code);
    const choice = starts.includes(start) &&
      fitting(result, room, start).find(entry => entry.length === Number(length));
    if (!choice) return gone;
    const time = new Intl.DateTimeFormat('en-GB', { timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit' })
      .format(new Date(result.checked_at));
    return {
      text: `${title(room, date)}, ${start}–${clock(minutes(start) + choice.length)}\n\n` +
        `Free when read at ${time}. NOT reserved yet: book it in RBS.` + (choice.gap ? `\n${GAP_NOTE}` : ''),
      rows: [[rbsLink], [button('« Length', `t|${date}|${code}|${value}`), daysButton]],
    };
  }

  async function bookings() {
    const result = await rbs('bookings', { filter: 'upcoming' });
    // Purpose and booking numbers are left out: chat messages are stored by Telegram.
    const lines = result.bookings.map(b => `${b.date} ${b.time}\n${b.room} (${b.status})`);
    if (result.more_pages) lines.push('More in RBS.');
    return { text: lines.join('\n\n') || 'No upcoming bookings.', rows: [[daysButton]] };
  }

  // Returns [needsRbs, screen builder].
  function route(data) {
    const [kind, date, ...args] = data.split('|');
    if (kind === 'my') return [true, bookings];
    if (kind === 'u') {
      readings.delete(date);
      return [true, () => day(date, ...args)];
    }
    const build = { d: day, r: room, t: lengths, l: summary }[kind];
    return build && date ? [!fresh(date), () => build(date, ...args)] : [false, home];
  }

  const keyboard = screen => ({ inline_keyboard: screen.rows });

  let newest; // The newest tap or message; answers to older ones are discarded.
  let newestOn; // The message that tap was on, if it was a tap.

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
    const data = press?.data ?? (command === '/bookings' ? 'my' : 'menu');
    const turn = Symbol();
    newest = turn;
    newestOn = press && message.message_id;
    const [slow, build] = route(data);

    // The screen on display. A typed message starts a new one.
    let current = press && { id: message.message_id, photo: Boolean(message.photo) };
    // Keeps one screen in the chat: text is edited in place; a picture has to be sent anew.
    const show = async screen => {
      if (newest !== turn) return;
      if (current && !current.photo && !screen.photo) {
        return telegram('editMessageText', { chat_id, message_id: current.id,
          text: screen.text.slice(0, 4000), reply_markup: keyboard(screen) }).catch(error => {
          if (!/message is not modified/i.test(error.message)) throw error;
        });
      }
      const sent = screen.photo ?
        await telegram('sendPhoto', { chat_id, photo: screen.photo, caption: screen.text.slice(0, 1000),
          reply_markup: keyboard(screen) }) :
        await telegram('sendMessage', { chat_id, text: screen.text.slice(0, 4000), reply_markup: keyboard(screen) });
      const old = current;
      current = { id: sent?.message_id, photo: Boolean(screen.photo) };
      // Telegram refuses to delete old messages; leaving one behind is harmless.
      if (old) await telegram('deleteMessage', { chat_id, message_id: old.id }).catch(() => {});
    };
    try {
      if (slow) await show({ text: 'Checking RBS, about 20 seconds...', rows: [] });
      await show(await build());
      // Overtaken while waiting: remove "Checking RBS...", unless the newer tap is using that message.
      if (slow && newest !== turn && current?.id && current.id !== newestOn) {
        await telegram('deleteMessage', { chat_id, message_id: current.id }).catch(() => {});
      }
    } catch (error) {
      if (!(error instanceof RbsError)) report(error);
      await show({ text: MESSAGES[error.code] ?? 'Something went wrong. Use the website if it persists.',
        rows: [[daysButton]] }).catch(report);
    }
  };
}
