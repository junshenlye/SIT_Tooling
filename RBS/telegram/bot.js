// Buttons only, no AI: what to book -> day -> picture of a building -> room -> tick half hours -> confirm -> book.
// My bookings -> cancel. A button carries its step; only a final Book or Cancel button is forgotten on restart.
import { ORIGIN, BOOKING_PATH, RbsError } from '../shared/config.js';
import { wasNotSent } from '../client/index.js';
import { leavesLoneGap } from '../shared/gap.js';
import { level, shortNames } from '../shared/rooms.js';
import { clock, minutes, TIMEZONE, today } from '../shared/time.js';
import { createHash } from 'node:crypto';
import { GROUPS, KINDS, withKind } from '../shared/kinds.js';

const FIRST = 7 * 60;
const LAST = 22 * 60;
const FRESH_MS = 2 * 60_000; // How long one reading of a day is reused while choosing.
const OFFER_MS = 5 * 60_000; // How long a "Book" button stays usable.
const CANCEL_REASON = 'Plans changed'; // RBS requires one.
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
const daysButton = button('« Menu', 'menu');

// A screen's date carries what is being booked: "2026-12-06" is a discussion room, "2026-12-06~b" badminton.
const kindName = key => Object.keys(KINDS).find(name => KINDS[name].code === (key.split('~')[1] ?? '')) ?? 'room';
const kindFor = key => KINDS[kindName(key)];
const keyFor = (date, name) => KINDS[name].code ? `${date}~${KINDS[name].code}` : date;
const iso = key => key.split('~')[0];
const on = key => ({ date: iso(key), ...withKind(kindName(key)) });

const dayLabel = date => new Intl.DateTimeFormat('en-GB', {
  weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC',
}).format(new Date(`${iso(date)}T00:00:00Z`));

// The ticked half hours are one number, bit 0 being 07:00, so a button can carry them.
const slotBit = start => 2 ** ((minutes(start) - FIRST) / 30);
const ticked = (mask, start) => Math.floor(mask / slotBit(start)) % 2 === 1;
const encode = mask => mask.toString(36);
const decode = value => Number.parseInt(value ?? '0', 36) || 0;
const duration = count => count % 2 ? `${count * 30} min` : `${count / 2} h`;

const allowance = result => result.credits_minutes === undefined ? 'Allowance left: not read.' :
  `Allowance left: ${result.credits_minutes} min.`;

const REFUSED = {
  lone_gap: () => 'That would leave a lone 30-minute gap. Take it too, or leave an hour.',
  not_found: () => 'That booking is no longer in your list.',
  not_cancellable: () => 'RBS no longer lets that booking be cancelled.',
  page: () => 'RBS did not show that booking on its cancel page.',
  gap: value => `RBS requires a ${value ?? 'minimum'} gap between bookings.`,
  notice: value => `Too soon: RBS wants this booked at least ${value ?? 'a few'} working day(s) ahead. Pick a later day.`,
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

const EVERY = '*'; // In place of a building name: all of them, which takes about twice as long.

export function createBot({ telegram, rbs, userId, now = () => new Date(), report = () => {} }) {
  const readings = new Map(); // "date|building" -> { result, at }
  const offers = new Map(); // id -> a checked choice waiting for the "Book" tap. Used once.
  let offerCount = 0;

  function offer(choice) {
    for (const [id, entry] of offers) if (now() - entry.at >= OFFER_MS) offers.delete(id);
    const id = `${now().getTime().toString(36)}${(offerCount++).toString(36)}`;
    offers.set(id, { ...choice, at: now() });
    return id;
  }

  const firstTime = date => iso(date) === today(now()) ? Math.max(FIRST, nextHalfHour(now())) : FIRST;
  const fresh = (date, building) => {
    const reading = readings.get(`${date}|${building}`);
    return reading && now() - reading.at < FRESH_MS ? reading.result : undefined;
  };
  const forget = date => {
    for (const key of readings.keys()) if (key.startsWith(`${date}|`)) readings.delete(key);
  };
  const buildingOf = (date, code) => kindName(date) === 'room' ? code.split('-')[0] : kindFor(date).label;

  // Telegram allows 64 bytes on a button, so a long court or table name travels as a short number.
  // The number comes from the name itself, so a button from before a restart can never mean another court.
  const aliases = new Map();
  const short = name => {
    if (Buffer.byteLength(name) <= 32) return name;
    const id = `#${createHash('sha256').update(name).digest('hex').slice(0, 12)}`;
    aliases.set(id, name);
    return id;
  };
  const long = code => code?.startsWith('#') ? aliases.get(code) : code;

  // A day is first read whole. Once that is old, only the building being looked at is read again.
  async function read(date, building) {
    const cached = fresh(date, building);
    if (cached) return cached;
    const result = await rbs('overview', { ...on(date), from: clock(firstTime(date)), to: clock(LAST),
      ...(building === EVERY ? { big: true } : { only: building }) });
    if (result.status !== 'unverified') {
      const entry = { result, at: now() };
      readings.set(`${date}|${building}`, entry);
      for (const image of result.images ?? []) readings.set(`${date}|${image.building}`, entry);
    }
    return result;
  }

  // Start times still ahead at which this room is free.
  const freeStarts = (result, room) => result.starts.filter((start, i) =>
    room.cells[i] === 'free' && minutes(start) >= firstTime(result.date));
  const dayData = date => `d|${date}`;

  function home() {
    const choice = ([name, kind]) => [button(`${kind.emoji} ${kind.label}`, `m|${name}`)];
    const top = Object.entries(KINDS).filter(([, kind]) => !kind.group);
    return { text: 'What do you want to book?',
      rows: [...top.map(choice),
        ...Object.entries(GROUPS).map(([name, group]) => [button(`${group.emoji} ${group.label}`, `g|${name}`)]),
        [button('My bookings', 'my')]] };
  }

  function groupMenu(name) {
    const inside = Object.entries(KINDS).filter(([, kind]) => kind.group === name);
    return { text: `${GROUPS[name].emoji} ${GROUPS[name].label}. Which one?`,
      rows: [...inside.map(([id, kind]) => [button(`${kind.emoji} ${kind.label}`, `m|${id}`)]), [daysButton]] };
  }

  const firstDays = new Map(); // kind -> { today, result }. RBS is asked once a day per kind.
  async function firstDay(name) {
    if (!KINDS[name].notice) return { earliest: today(now()) };
    const known = firstDays.get(name);
    if (known?.today === today(now())) return known.result;
    try {
      const result = await rbs('earliest', withKind(name));
      firstDays.set(name, { today: today(now()), result });
      return result;
    } catch (error) {
      if (['LOGIN_BLOCKED', 'SERVER_UNREACHABLE'].includes(error.code)) throw error;
      report(error);
      return { unknown: true };
    }
  }

  // Only days RBS will take a booking for are offered.
  async function daysFor(name) {
    const kind = KINDS[name];
    const { earliest = today(now()), notice_days: notice, unknown } = await firstDay(name);
    const first = Date.parse(`${earliest}T00:00:00Z`);
    const days = Array.from({ length: kind.days }, (_, i) => new Date(first + i * 86_400_000).toISOString().slice(0, 10));
    const buttons = days.map(date => button(date === today(now()) ? 'Today' : dayLabel(date), dayData(keyFor(date, name))));
    // After the last slot, today is not worth a button.
    if (days[0] === today(now()) && firstTime(days[0]) >= LAST) buttons.shift();
    const lines = [`${kind.emoji} ${kind.label}. Which day?`];
    if (notice) lines.push(`RBS needs ${notice} days' notice for this. First day you can book: ${dayLabel(earliest)}.`);
    if (unknown) lines.push('I could not check how much notice this needs, so RBS may refuse the nearest days.');
    return { text: lines.join('\n'),
      rows: [...spread(buttons, 3), [daysButton, button('My bookings', 'my')]] };
  }

  // The picture of one building, with a button for each of its rooms that still has time.
  async function day(date, wanted) {
    if (firstTime(date) >= LAST) return { text: 'Too late for today.', rows: [[daysButton]] };
    const result = await read(date, wanted);
    if (!result.images?.length) {
      return { text: `${dayLabel(date)}\nCould not check any room. This does NOT mean they are all booked.`,
        rows: [[rbsLink], [daysButton]] };
    }
    const open = building => result.rooms.filter(room => room.building === building &&
      freeStarts(result, room).length);
    const pictured = result.images.map(image => image.building);
    const building = pictured.includes(wanted) ? wanted : pictured.find(name => open(name).length) ?? pictured[0];
    const buildings = result.buildings ?? pictured;
    const all = result.rooms.filter(room => room.building === building);
    const names = shortNames(all);
    const free = open(building);
    const lines = [`${dayLabel(date)} · ${building}: ` +
      (free.length ? `${free.length} of ${all.length} ${kindFor(date).noun} have free time. Tap one.` : 'no free time.')];
    if (result.status === 'partial') lines.push('Incomplete: some rooms or times could not be read.');
    lines.push(allowance(result));
    const tabs = buildings.length > 1 ? spread(buildings.map(name =>
      button(name === building ? `• ${name} •` : name, `d|${date}|${name}`)), 5) : [];
    const rooms = free.slice(0, MAX_ROOMS).map(room => button(names[all.indexOf(room)], `r|${date}|${short(room.room)}`));
    return {
      photo: Buffer.from(result.images[pictured.indexOf(building)].image, 'base64'),
      text: lines.join('\n'),
      rows: [...tabs, ...spread(rooms, 3),
        ...(buildings.length > 1 ? [[button('« All buildings', `d|${date}`)]] : []),
        [daysButton, button('Refresh', `u|${date}|${building}`), rbsLink]],
    };
  }

  // A day opens here: every building in one picture. Picking one then shows its rooms from the same reading.
  async function whole(date) {
    if (firstTime(date) >= LAST) return { text: 'Too late for today.', rows: [[daysButton]] };
    const result = await read(date, EVERY);
    if (!result.big) {
      return { text: `${dayLabel(date)}\nCould not check any room. This does NOT mean they are all booked.`,
        rows: [[rbsLink], [daysButton]] };
    }
    const names = result.images.map(image => image.building);
    const counts = names.map(name => {
      const rooms = result.rooms.filter(room => room.building === name);
      return `${name} ${rooms.filter(room => freeStarts(result, room).length).length}/${rooms.length}`;
    });
    const lines = [`${dayLabel(date)} · rooms with free time: ${counts.join(', ')}`, 'Pick a building.'];
    if (result.status === 'partial') lines.push('Incomplete: some rooms or times could not be read.');
    lines.push(allowance(result));
    return {
      photo: Buffer.from(result.big, 'base64'),
      text: lines.join('\n'),
      rows: [...spread(names.map(name => button(name, `d|${date}|${name}`)), 5),
        [daysButton, button('Refresh', `u|${date}|${EVERY}`), rbsLink]],
    };
  }

  // Looks the room up in the reading; `gone` is the screen to show if it is no longer there.
  async function pick(date, code) {
    const result = await read(date, buildingOf(date, code));
    const room = result.rooms?.find(entry => entry.room === code);
    const gone = { text: 'That is no longer free, or could not be read.',
      rows: [[button('See the day', `d|${date}`), daysButton]] };
    return { result, room, starts: room ? freeStarts(result, room) : [], gone };
  }

  const title = (room, date) => (kindName(date) === 'room' ? [
    [room.building, level(room) && `Level ${level(room)}`, room.room.split('-').at(-1),
      `${room.capacity ?? '?'} seats`].filter(Boolean).join(' · '),
    room.room, dayLabel(date),
  ] : [`${kindFor(date).emoji} ${room.room}`, dayLabel(date)]).join('\n');

  // Half hours work like RBS: the whole day, tap to tick, tap again to untick, then confirm.
  async function room(date, code, value) {
    const { result, room, starts, gone } = await pick(date, code);
    if (!starts.length) return gone;
    // Anything ticked that is no longer free is dropped.
    const chosen = starts.filter(start => ticked(decode(value), start));
    const mask = chosen.reduce((sum, start) => sum + slotBit(start), 0);
    const to = next => `r|${date}|${short(code)}|${encode(next)}`;
    // Every half hour still ahead is shown; only free ones can be ticked.
    const times = result.starts.map((start, i) => {
      if (minutes(start) < firstTime(date)) return undefined;
      if (chosen.includes(start)) return button(`✅ ${start}`, to(mask - slotBit(start)));
      if (starts.includes(start)) return button(start, to(mask + slotBit(start)));
      return button(`${{ taken: '✖', closed: '–' }[room.cells[i]] ?? '?'} ${start}`, 'x');
    }).filter(Boolean);
    const over = chosen.length * 30 > (result.credits_minutes ?? Infinity);
    const stranded = kindFor(date).gapRule && leavesLoneGap(room.cells, result.starts.map(start => chosen.includes(start)));
    const lines = [title(room, date), allowance(result), '',
      chosen.length ? `Selected: ${freeRanges(chosen)} (${duration(chosen.length)})` :
        'Tap each half hour you want, then Confirm.',
      '✖ booked   – closed'];
    if (stranded) lines.push(`❌ ${REFUSED.lone_gap()}`);
    if (over) lines.push('❌ More than your allowance. Untick some.');
    const confirm = chosen.length ? [[button('Clear', to(0)),
      ...(over || stranded ? [] : [button(`Confirm ${duration(chosen.length)}`, `c|${date}|${short(code)}|${encode(mask)}`)])]] : [];
    return { text: lines.join('\n'),
      rows: [...spread(times, 4), ...confirm, [button('« Back', `d|${date}|${room.building}`), daysButton]] };
  }

  // Asks RBS itself whether the ticked half hours are allowed. Nothing is booked.
  async function confirm(date, code, value) {
    const { result, room, starts, gone } = await pick(date, code);
    const mask = decode(value);
    const chosen = result.starts?.filter(start => ticked(mask, start)) ?? [];
    if (!chosen.length || chosen.some(start => !starts.includes(start))) return gone;
    const answer = await rbs('check', { room: code, ...on(date), slots: chosen });
    const lines = [title(room, date), `${freeRanges(chosen)} (${duration(chosen.length)})`, ''];
    // Booking handles one unbroken block, so that it can be found again in the bookings list.
    const oneBlock = chosen.every((start, i) => !i || minutes(start) === minutes(chosen[i - 1]) + 30);
    const bookable = answer.verdict === 'ok' && oneBlock;
    if (bookable) lines.push('✅ RBS allows this. Not booked yet.', 'How many people? Tap to continue.');
    else if (answer.verdict === 'ok') lines.push('✅ RBS allows this, but I book one unbroken block at a time.');
    else if (answer.verdict === 'refused') lines.push(`❌ ${REFUSED[answer.reason]?.(answer.value) ?? 'RBS refuses this.'}`);
    else lines.push('RBS gave an answer I do not recognise, so I cannot say if this is allowed.');
    if (answer.credits_minutes !== undefined) lines.push(allowance(answer));
    // The reading no longer matches RBS, so the next screen reads again.
    if (['taken', 'credits', 'lone_gap'].includes(answer.reason)) forget(date);
    const change = button('« Change times', `r|${date}|${short(code)}|${value}`);
    const most = room.capacity ?? 8;
    const counts = [1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 30, 50, 100].filter(count => count <= most);
    const people = counts.map(count => button(String(count), `p|${date}|${short(code)}|${value}|${count}`));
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
    const id = offer({ kind: 'book', date, room: code, slots: chosen, attendees, name: room });
    return {
      text: [title(room, date), `${freeRanges(chosen)} (${duration(chosen.length)})`, `${attendees} people`, '',
        'Book it? Tap the purpose. This makes a real booking.'].join('\n'),
      rows: [...kindFor(date).purposes.map((purpose, i) => [button(`📌 Book · ${purpose}`, `b|${date}|${id}|${i}`)]),
        [button('« Change times', `r|${date}|${short(code)}|${value}`), daysButton]],
    };
  }

  // An offer is used once: one tap, one attempt.
  function take(id, kind) {
    const entry = offers.get(id);
    if (entry?.kind !== kind) return undefined;
    offers.delete(id);
    return now() - entry.at < OFFER_MS ? entry : undefined;
  }

  const done = rows => [...rows, [button('My bookings', 'my'), daysButton]];

  async function reserve(date, id, purpose) {
    const choice = take(id, 'book');
    if (!choice || !kindFor(date).purposes[purpose]) {
      return { text: 'That Book button was already used or has expired. Check My bookings, or choose the time again.',
        rows: done([]) };
    }
    const { room, slots, attendees, name } = choice;
    const head = [title(name, date), `${freeRanges(slots)} (${duration(slots.length)})`, ''];
    const unclear = { text: [...head, '⚠ I could not confirm whether this was booked.',
      'Check My bookings before trying again. I will not retry.'].join('\n'), rows: done([[rbsLink]]) };
    let answer;
    try {
      answer = await rbs('book', { room, ...on(date), slots, attendees, purpose: kindFor(date).purposes[purpose] });
    } catch (error) {
      if (wasNotSent(error)) throw error;
      report(new Error(`Booking outcome unknown: ${error.code ?? error.name}`));
      return unclear;
    } finally {
      forget(date);
    }
    if (answer.status === 'booked') {
      return { text: [...head, `✅ BOOKED (${answer.state}).`, `${attendees} people · ${kindFor(date).purposes[purpose]}`].join('\n'),
        rows: done([]) };
    }
    if (answer.status === 'refused') {
      return { text: [...head, `❌ Not booked. ${REFUSED[answer.reason]?.() ?? 'RBS refused.'}`].join('\n'),
        rows: done([]) };
    }
    return unclear;
  }

  async function bookings() {
    // Courts, halls and labs need approval, and wait in their own list until they have it.
    const [{ bookings: listed }, { bookings: waiting }] = await Promise.all(
      ['upcoming', 'pending'].map(filter => rbs('bookings', { filter })));
    const all = [...listed, ...waiting.filter(row => !listed.some(other => other.bookingId === row.bookingId))];
    // Purpose and booking numbers are left out: chat messages are stored by Telegram.
    const lines = all.map(b => `${b.date} ${b.time}\n${b.room} (${b.status})`);
    const cancels = all.filter(b => b.cancellable).slice(0, 20).map(b => {
      const label = `${b.date.replace(/ \d{4}$/, '')} ${b.time.split('-')[0]} ${shortNames([b])[0].replace(/^L\S+ /, '')}`;
      return [button(`✖ Cancel ${label}`,
        `k|${offer({ kind: 'ask', bookingId: b.bookingId, label: `${b.room}\n${b.date} ${b.time}` })}`)];
    });
    return { text: lines.join('\n\n') || 'No upcoming bookings.', rows: [...cancels, [daysButton]] };
  }

  const stale = () => ({ text: 'That button was already used or has expired. Open My bookings again.',
    rows: done([]) });

  function askCancel(id) {
    const entry = take(id, 'ask');
    if (!entry) return stale();
    const next = offer({ ...entry, kind: 'cancel' });
    return { text: `Cancel this booking on RBS?\n\n${entry.label}\n\nA late cancellation can carry a penalty.`,
      rows: [[button('Yes, cancel it', `z|${next}`)], [button('Keep it', 'my')]] };
  }

  async function cancelBooking(id) {
    const entry = take(id, 'cancel');
    if (!entry) return stale();
    const unclear = { text: `${entry.label}\n\n⚠ I could not confirm whether this was cancelled.\n` +
      'Check My bookings. I will not retry.', rows: done([[rbsLink]]) };
    let answer;
    try {
      answer = await rbs('cancel', { bookingId: entry.bookingId, reason: CANCEL_REASON });
    } catch (error) {
      if (wasNotSent(error)) throw error;
      report(new Error(`Cancel outcome unknown: ${error.code ?? error.name}`));
      return unclear;
    } finally {
      readings.clear();
    }
    if (answer.status === 'cancelled') {
      const penalty = /penalty/i.test(answer.state) ?
        `\nRBS marked it "${answer.state}": the minutes may not come back.` : '';
      return { text: `${entry.label}\n\n✅ CANCELLED.${penalty}`, rows: done([]) };
    }
    if (answer.status === 'refused') {
      return { text: `${entry.label}\n\n❌ Not cancelled. ${REFUSED[answer.reason]?.() ?? 'RBS refused.'}`,
        rows: done([]) };
    }
    return unclear;
  }

  // Returns [needsRbs, screen builder].
  function route(data) {
    const [kind, date, ...args] = data.split('|');
    if (kind === 'my') return [true, bookings];
    if (kind === 'm' && Object.hasOwn(KINDS, date ?? '')) {
      return [KINDS[date].notice && firstDays.get(date)?.today !== today(now()), () => daysFor(date)];
    }
    if (kind === 'g' && Object.hasOwn(GROUPS, date ?? '')) return [false, () => groupMenu(date)];
    if (['r', 'c', 'p'].includes(kind)) {
      args[0] = long(args[0]);
      if (!args[0]) return [false, home];
    }
    // Courts and tables are one group, so a day opens straight on them.
    if (kind === 'd' && date && !args[0] && kindName(date) !== 'room') args[0] = kindFor(date).label;
    if (kind === 'u') {
      forget(date);
      return [true, () => args[0] === EVERY ? whole(date) : day(date, ...args)];
    }
    if (kind === 'd' && date && !args[0]) return [!fresh(date, EVERY), () => whole(date)];
    if (kind === 'k') return [false, () => askCancel(date)];
    if (kind === 'z') return [true, () => cancelBooking(date)];
    const build = { d: day, r: room, c: confirm, p: review, b: reserve }[kind];
    // Confirm and Book always ask RBS, so they always wait.
    // A building's picture names its building; every other screen is for a room, whose code names it.
    const building = kind === 'd' ? args[0] : kind === 'b' ? '' : buildingOf(date ?? '', args[0] ?? '');
    return build && date ? [kind === 'c' || kind === 'b' || !fresh(date, building), () => build(date, ...args)] : [false, home];
  }

  const keyboard = screen => ({ inline_keyboard: screen.rows });

  const inFlight = new Set(); // Offers being acted on right now; further taps on them are ignored.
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
    const data = press?.data ?? ({ '/booking': 'my', '/bookings': 'my',
      '/room': 'm|room', '/badminton': 'm|badminton', '/pool': 'm|pool', '/tennis': 'm|tennis',
      '/sports': 'g|sports' }[command] ?? 'menu');
    // A booked time on the picker: tapping it does nothing, and must not cancel what is loading.
    if (data === 'x') return;
    // The offer a tap acts on, if it books ("b|date|offer|purpose") or cancels ("z|offer").
    const parts = data.split('|');
    const booking = { b: parts[2], z: parts[1] }[parts[0]];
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
      const waiting = booking ? `${parts[0] === 'z' ? 'Cancelling' : 'Booking'}, please wait. Do not tap again...` :
        /^(d\|[^|]*|u\|[^|]*\|\*)$/.test(data) ? 'Reading every building, about 20 seconds...' :
        'Checking RBS, a few seconds...';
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
