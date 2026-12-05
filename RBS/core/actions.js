// Each action checks its input first, then returns the read to run on a signed-in page.
import { book, bookQuery } from './book.js';
import { bookingStatus, listBookings } from './bookings.js';
import { RbsError } from './config.js';
import { overview } from './overview.js';
import { findQuery, findRooms, roomSchedule } from './rooms.js';
import { checkSlots } from './rules.js';
import { clock, minutes, today, validateWindow } from './time.js';

function roomCode(room) {
  if (typeof room !== 'string' || !/^[A-Z0-9][A-Z0-9-]{2,99}$/i.test(room)) {
    throw new RbsError('INVALID_ROOM', 'Use a room code such as E2-03-07-DR209.');
  }
  return room.toUpperCase();
}

export const actions = {
  find(input) {
    const query = findQuery(input);
    return { query, task: page => findRooms(page, query) };
  },
  overview({ date, from = '07:00', to = '22:00', buildings }) {
    const query = findQuery({ date, from, to, duration: 30, buildings });
    return { query, task: page => overview(page, query) };
  },
  schedule({ room, date, from, to }) {
    validateWindow({ date, from, to });
    const query = { room: roomCode(room), date, from, to };
    return { query, task: page => roomSchedule(page, query) };
  },
  check({ room, date, slots }) {
    if (!Array.isArray(slots) || !slots.length || slots.length > 30 ||
      !slots.every(slot => /^(?:[01]\d|2[0-3]):(?:00|30)$/.test(slot))) {
      throw new RbsError('INVALID_TIME', 'Give 1 to 30 half-hour start times such as 14:00.');
    }
    const picked = [...new Set(slots)].sort();
    // The range RBS lists: the whole day, or from the first chosen slot if today's morning has gone.
    const from = date === today() ? picked[0] : [picked[0], '07:00'].sort()[0];
    const to = [clock(minutes(picked.at(-1)) + 30), '22:00'].sort()[1];
    validateWindow({ date, from, to });
    const query = { room: roomCode(room), date, from, to, slots: picked };
    return { query, task: page => checkSlots(page, query) };
  },
  book(input) {
    const query = bookQuery(input, actions.check(input).query);
    const attempt = {}; // Shared by every run of this task, so a save is sent once at most.
    return { query, task: page => book(page, query, attempt) };
  },
  bookings({ filter } = {}) {
    const query = { filter: bookingStatus(filter) };
    return { query, task: page => listBookings(page, query.filter) };
  },
};
