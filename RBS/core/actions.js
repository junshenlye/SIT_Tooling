// Each action checks its input first, then returns the read to run on a signed-in page.
import { book, bookQuery } from './book.js';
import { cancel } from './cancel.js';
import { bookingStatus, listBookings } from './bookings.js';
import { RbsError } from '../shared/config.js';
import { overview } from './overview.js';
import { earliestDay } from './earliest.js';
import { findQuery, findRooms, roomSchedule } from './rooms.js';
import { checkSlots } from './rules.js';
import { withKind } from '../shared/kinds.js';
import { clock, currentHalfHour, minutes, today, validateWindow } from '../shared/time.js';

function roomCode(room, kind) {
  // Courts and tables have ordinary names, with spaces.
  const recreation = 'kind' in withKind(kind);
  const shape = recreation ? /^[\p{L}\p{N}][\p{L}\p{N} ().,&/#'_-]{1,99}$/u : /^[A-Z0-9][A-Z0-9-]{2,99}$/i;
  if (typeof room !== 'string' || !shape.test(room)) {
    throw new RbsError('INVALID_ROOM', recreation ? 'Use the name exactly as a search returned it.' :
      'Use a room code such as E2-03-07-DR209.');
  }
  return room.toUpperCase();
}

export const actions = {
  find(input) {
    const query = findQuery(input);
    return { query, task: page => findRooms(page, query) };
  },
  // `only` names the one building to read ('' for the first). Without it, every building is read.
  // `big` also draws every building read into one picture.
  overview({ date, from = '07:00', to = '22:00', buildings, only, big, kind }) {
    if (only !== undefined && (typeof only !== 'string' || only.length > 40)) {
      throw new RbsError('INVALID_BUILDING', 'Give one building name.');
    }
    const query = { ...findQuery({ date, from, to, duration: 30, buildings, kind }), only, big: big === true };
    return { query, task: page => overview(page, query) };
  },
  schedule({ room, date, from, to, kind }) {
    validateWindow({ date, from, to });
    const query = { room: roomCode(room, kind), date, from, to, ...withKind(kind) };
    return { query, task: page => roomSchedule(page, query) };
  },
  check({ room, date, slots, kind }) {
    if (!Array.isArray(slots) || !slots.length || slots.length > 30 ||
      !slots.every(slot => /^(?:[01]\d|2[0-3]):(?:00|30)$/.test(slot))) {
      throw new RbsError('INVALID_TIME', 'Give 1 to 30 half-hour start times such as 14:00.');
    }
    const picked = [...new Set(slots)].sort();
    // The range RBS lists: the whole day, or for today from the half hour now running, so that the
    // neighbours of the choice are always seen.
    const from = [picked[0], date === today() ? currentHalfHour() : '07:00'].sort()[0];
    const to = [clock(minutes(picked.at(-1)) + 30), '22:00'].sort()[1];
    validateWindow({ date, from, to });
    const query = { room: roomCode(room, kind), date, from, to, slots: picked, ...withKind(kind) };
    return { query, task: page => checkSlots(page, query) };
  },
  book(input) {
    const query = bookQuery(input, actions.check(input).query);
    const attempt = {}; // Shared by every run of this task, so a save is sent once at most.
    return { query, task: page => book(page, query, attempt) };
  },
  cancel({ bookingId, reason } = {}) {
    if (typeof bookingId !== 'string' || !/^[A-Z0-9]{8,40}$/i.test(bookingId)) {
      throw new RbsError('INVALID_BOOKING', 'Give the booking ID from your bookings list.');
    }
    const text = typeof reason === 'string' ? reason.trim() : '';
    if (text.length < 3 || text.length > 100) throw new RbsError('INVALID_REASON', 'Give a reason of 3 to 100 characters.');
    const query = { bookingId, reason: text };
    const attempt = {};
    return { query, task: page => cancel(page, query, attempt) };
  },
  earliest({ kind } = {}) {
    // The day is part of the query, so a cached answer is not reused after midnight.
    const query = { ...withKind(kind), today: today() };
    return { query, task: page => earliestDay(page, query) };
  },
  bookings({ filter } = {}) {
    const query = { filter: bookingStatus(filter) };
    return { query, task: page => listBookings(page, query.filter) };
  },
};
