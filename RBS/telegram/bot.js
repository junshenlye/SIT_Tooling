// Buttons only, no AI: day -> picture of a building -> room -> tick half hours -> confirm -> book.
// Every step is carried in the button itself, so a restart loses nothing.
import { ORIGIN, BOOKING_PATH, RbsError } from '../core/config.js';
import { level, shortNames } from '../core/overview.js';
import { clock, minutes, TIMEZONE, today } from '../core/time.js';

const FIRST = 7 * 60;
const LAST = 22 * 60;
const FRESH_MS = 5 * 60_000; // How long one reading of a day is reused while choosing.
const OFFER_MS = 5 * 60_000; // How long a "Book" button stays usable.
const PURPOSES = ['Study discussion', 'Project meeting']; // Preset: chat messages are stored by Telegram.
const MAX_ROOMS = 90; // Telegram refuses a keyboard of more than about 100 buttons.

const MESSAGES = {
  LOGIN_BLOCKED: 'SIT sign-in is blocked. Check it on the server before unlocking.',
  SERVER_UNREACHABLE: 'The RBS server is not answering. Use the website for now.',
  PORTAL_UNAVAILABLE: 'RBS is not answering. Try later or use the website.',
  BUSY: 'Busy with other requests. Try again in a minute.',
  TIMEOUT: 'RBS took too long. Try again.',
  INVALID_DATE: 'That date has passed. Start again.',
  INVALID_TIME: 'That time has passed. Start again.',
  ROOM_NOT_FOUND: 'RBS no longer lists that room. Start again.',
  UNVERIFIED: 'RBS could not be asked about that. Use the website.',
  BOOKING_NOT_ALLOWED: 'The server does not allow this bot to book. Restart the server, then the bot.',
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

// The ticked half hours are one number, bit 0 being 07:00, so a button can carry them.
const slotBit = start => 2 ** ((minutes(start) - FIRST) / 30);
const ticked = (mask, start) => Math.floor(mask / slotBit(start)) % 2 === 1;
const encode = mask => mask.toString(36);
const decode = value => Number.parseInt(value ?? '0', 36) || 0;
const duration = count => count % 2 ? `${count * 30} min` : `${count / 2} h`;

// Would this choice strand a single free half hour against another booking? RBS's pre-check was seen to
// accept that, so it is only a warning, in case the rule is applied later or by a person.
function leavesGap(cells, chosen) {
  const used = i => chosen[i] || cells[i] === 'taken';
  return cells.some((cell, i) => cell === 'free' && !chosen[i] && (chosen[i - 1] || chosen[i + 1]) &&
    used(i - 1) && used(i + 1));
}
const allowance = result => result.credits_minutes === undefined ? 'Allowance left: not read.' :
  `Allowance left: ${result.credits_minutes} min.`;
const GAP_NOTE = '⚠ This leaves a lone 30-minute gap.';

const REFUSED = {
  gap: value => `RBS requires a ${value ?? 'minimum'} gap between bookings.`,
  notice: value => `This room cannot be booked within ${value ?? 'a few'} working day(s).`,
  max_bookings: () => 'You have reached the maximum number of bookings.',
  credits: () => 'You do not have enough booking credits.',
  sequence: () => 'RBS wants the half hours to be next to each other.',
  certificate: () => 'You do not have the safety certificate this room needs.',
  taken: () => 'One of those half hours is no longer free.',
  doublebooking: () => 'RBS says this would be a double booking.',
  capacity: () => 'That is more people than the room holds.',
  supporter: () => 'This room needs a supporter. Book it on the website.',
  category: () => 'This room needs a purpose category. Book it on the website.',
  permission: () => 'Your account may not make a normal booking of this room.',
  confirmation: () => 'RBS did not offer that exact booking. Check it on the website.',
  rbs: () => 'RBS did not save the booking.',
  unknown: () => 'RBS gave an answer I do not recognise.',
};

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
  const offers = new Map(); // id -> a checked choice waiting for the "Book" tap. Used once.
  let offerCount = 0;

  function offer(choice) {
    for (const [id, entry] of offers) if (now() - entry.at >= OFFER_MS) offers.delete(id);
    const id = `${now().getTime().toString(36)}${(offerCount++).toString(36)}`;
    offers.set(id, { ...choice, at: now() });
    return id;
  }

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
    lines.push(allowance(result));
    const tabs = buildings.length > 1 ? spread(buildings.map(name =>
      button(name === building ? `• ${name} •` : name, `d|${date}|${name}`)), 5) : [];
    const rooms = free.slice(0, MAX_ROOMS).map(room => button(names[all.indexOf(room)], `r|${date}|${room.room}`));
    return {
      photo: Buffer.from(result.images[buildings.indexOf(building)].image, 'base64'),
      text: lines.join('\n'),
      rows: [...tabs, ...spread(rooms, 3), [daysButton, button('Refresh', `u|${date}|${building}`), rbsLink]],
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

  const title = (room, date) => [
    [room.building, level(room) && `Level ${level(room)}`, room.room.split('-').at(-1),
      `${room.capacity ?? '?'} seats`].filter(Boolean).join(' · '),
    room.room, dayLabel(date),
  ].join('\n');

  // Half hours work like RBS: the whole day, tap to tick, tap again to untick, then confirm.
  async function room(date, code, value) {
    const { result, room, starts, gone } = await pick(date, code);
    if (!starts.length) return gone;
    // Anything ticked that is no longer free is dropped.
    const chosen = starts.filter(start => ticked(decode(value), start));
    const mask = chosen.reduce((sum, start) => sum + slotBit(start), 0);
    const to = next => `r|${date}|${code}|${encode(next)}`;
    // Every half hour still ahead is shown; only free ones can be ticked.
    const times = result.starts.map((start, i) => {
      if (minutes(start) < firstTime(date)) return undefined;
      if (chosen.includes(start)) return button(`✅ ${start}`, to(mask - slotBit(start)));
      if (starts.includes(start)) return button(start, to(mask + slotBit(start)));
      return button(`${{ taken: '✖', closed: '–' }[room.cells[i]] ?? '?'} ${start}`, 'x');
    }).filter(Boolean);
    const over = chosen.length * 30 > (result.credits_minutes ?? Infinity);
    const lines = [title(room, date), allowance(result), '',
      chosen.length ? `Selected: ${freeRanges(chosen)} (${duration(chosen.length)})` :
        'Tap each half hour you want, then Confirm.',
      '✖ booked   – closed'];
    if (leavesGap(room.cells, result.starts.map(start => chosen.includes(start)))) lines.push(GAP_NOTE);
    if (over) lines.push('❌ More than your allowance. Untick some.');
    const confirm = chosen.length ? [[button('Clear', to(0)),
      ...(over ? [] : [button(`Confirm ${duration(chosen.length)}`, `c|${date}|${code}|${encode(mask)}`)])]] : [];
    return { text: lines.join('\n'),
      rows: [...spread(times, 4), ...confirm, [button('« Rooms', `d|${date}|${room.building}`), daysButton]] };
  }

  // Asks RBS itself whether the ticked half hours are allowed. Nothing is booked.
  async function confirm(date, code, value) {
    const { result, room, starts, gone } = await pick(date, code);
    const mask = decode(value);
    const chosen = result.starts?.filter(start => ticked(mask, start)) ?? [];
    if (!chosen.length || chosen.some(start => !starts.includes(start))) return gone;
    const answer = await rbs('check', { room: code, date, slots: chosen });
    const lines = [title(room, date), `${freeRanges(chosen)} (${duration(chosen.length)})`, ''];
    // Booking handles one unbroken block, so that it can be found again in the bookings list.
    const oneBlock = chosen.every((start, i) => !i || minutes(start) === minutes(chosen[i - 1]) + 30);
    const bookable = answer.verdict === 'ok' && oneBlock;
    if (bookable) lines.push('✅ RBS allows this. Not booked yet.', 'How many people? Tap to continue.');
    else if (answer.verdict === 'ok') lines.push('✅ RBS allows this, but I book one unbroken block at a time.');
    else if (answer.verdict === 'refused') lines.push(`❌ ${REFUSED[answer.reason]?.(answer.value) ?? 'RBS refuses this.'}`);
    else lines.push('RBS gave an answer I do not recognise, so I cannot say if this is allowed.');
    if (answer.credits_minutes !== undefined) lines.push(allowance(answer));
    if (leavesGap(room.cells, result.starts.map(start => chosen.includes(start)))) lines.push(GAP_NOTE);
    // The reading no longer matches RBS, so the next screen reads again.
    if (answer.reason === 'taken' || answer.reason === 'credits') readings.delete(date);
    const change = button('« Change times', `r|${date}|${code}|${value}`);
    const people = Array.from({ length: Math.min(room.capacity ?? 8, 8) }, (_, i) =>
      button(String(i + 1), `p|${date}|${code}|${value}|${i + 1}`));
    return { text: lines.join('\n'), rows: [
      ...(bookable ? spread(people, 4) : answer.verdict === 'refused' ? [] : [[rbsLink]]),
      [change, daysButton]] };
  }

  // The last screen before booking: everything spelled out, and one button per purpose.
  async function review(date, code, value, count) {
    const { result, room, starts, gone } = await pick(date, code);
    const chosen = result.starts?.filter(start => ticked(decode(value), start)) ?? [];
    const attendees = Number(count);
    if (!chosen.length || !attendees || chosen.some(start => !starts.includes(start))) return gone;
    const id = offer({ date, room: code, slots: chosen, attendees, name: room });
    return {
      text: [title(room, date), `${freeRanges(chosen)} (${duration(chosen.length)})`, `${attendees} people`, '',
        'Book it? Tap the purpose. This makes a real booking.'].join('\n'),
      rows: [...PURPOSES.map((purpose, i) => [button(`📌 Book · ${purpose}`, `b|${date}|${id}|${i}`)]),
        [button('« Change times', `r|${date}|${code}|${value}`), daysButton]],
    };
  }

  const done = rows => [...rows, [button('My bookings', 'my'), daysButton]];

  async function reserve(date, id, purpose) {
    const choice = offers.get(id);
    offers.delete(id); // One tap, one attempt.
    if (!choice || now() - choice.at >= OFFER_MS || !PURPOSES[purpose]) {
      return { text: 'That Book button was already used or has expired. Check My bookings, or choose the time again.',
        rows: done([]) };
    }
    const { room, slots, attendees, name } = choice;
    const head = [title(name, date), `${freeRanges(slots)} (${duration(slots.length)})`, ''];
    const unclear = { text: [...head, '⚠ I could not confirm whether this was booked.',
      'Check My bookings before trying again. I will not retry.'].join('\n'), rows: done([[rbsLink]]) };
    let answer;
    try {
      answer = await rbs('book', { room, date, slots, attendees, purpose: PURPOSES[purpose] });
    } catch (error) {
      // These are refused before anything reaches RBS; anything else may have happened mid-booking.
      if (['BOOKING_NOT_ALLOWED', 'BUSY', 'LOGIN_BLOCKED', 'NOT_CONFIGURED', 'ROOM_NOT_FOUND', 'ROOM_NOT_BOOKABLE']
        .includes(error.code) ||
        error.code?.startsWith('INVALID')) throw error;
      report(new Error(`Booking outcome unknown: ${error.code ?? error.name}`));
      return unclear;
    } finally {
      readings.delete(date);
    }
    if (answer.status === 'booked') {
      return { text: [...head, `✅ BOOKED (${answer.state}).`, `${attendees} people · ${PURPOSES[purpose]}`].join('\n'),
        rows: done([]) };
    }
    if (answer.status === 'refused') {
      return { text: [...head, `❌ Not booked. ${REFUSED[answer.reason]?.() ?? 'RBS refused.'}`].join('\n'),
        rows: done([]) };
    }
    return unclear;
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
    const build = { d: day, r: room, c: confirm, p: review, b: reserve }[kind];
    // Confirm and Book always ask RBS, so they always wait.
    return build && date ? [kind === 'c' || kind === 'b' || !fresh(date), () => build(date, ...args)] : [false, home];
  }

  const keyboard = screen => ({ inline_keyboard: screen.rows });

  const inFlight = new Set(); // Offers being booked right now; further taps on them are ignored.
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
    // A booked time on the picker: tapping it does nothing, and must not cancel what is loading.
    if (data === 'x') return;
    const booking = data.startsWith('b|') ? data.split('|')[2] : undefined;
    // A second tap while booking changes nothing and must not suggest nothing was sent.
    if (inFlight.has(booking)) return;
    if (booking) inFlight.add(booking);
    const turn = Symbol();
    newest = turn;
    newestOn = press && message.message_id;
    const [slow, build] = route(data);

    // The screen on display. A typed message starts a new one.
    let current = press && { id: message.message_id, photo: Boolean(message.photo) };
    // Keeps one screen in the chat: text is edited in place; a picture has to be sent anew.
    const show = async (screen, always) => {
      if (newest !== turn && !always) return;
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
      const waiting = booking ? 'Booking, please wait. Do not tap again...' :
        'Checking RBS, about 20 seconds...';
      if (slow) await show({ text: waiting, rows: [] });
      const screen = await build();
      // Overtaken: the outcome of a booking is still delivered, as its own message.
      if (booking && newest !== turn && current?.id === newestOn) current = undefined;
      await show(screen, Boolean(booking));
      // Overtaken while waiting: remove "Checking RBS...", unless the newer tap is using that message.
      if (slow && !booking && newest !== turn && current?.id && current.id !== newestOn) {
        await telegram('deleteMessage', { chat_id, message_id: current.id }).catch(() => {});
      }
    } catch (error) {
      if (!(error instanceof RbsError)) report(error);
      const fallback = booking ? 'Something went wrong. Check My bookings before trying again.' :
        'Something went wrong. Use the website if it persists.';
      await show({ text: MESSAGES[error.code] ?? fallback,
        rows: [[...(booking ? [button('My bookings', 'my')] : []), daysButton]] }, Boolean(booking)).catch(report);
    } finally {
      inFlight.delete(booking);
    }
  };
}
