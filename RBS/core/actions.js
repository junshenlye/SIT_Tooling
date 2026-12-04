// Each action checks its input first, then returns the read to run on a signed-in page.
import { bookingStatus, listBookings } from './bookings.js';
import { RbsError } from './config.js';
import { overview } from './overview.js';
import { findQuery, findRooms, roomSchedule } from './rooms.js';
import { validateWindow } from './time.js';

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
    if (typeof room !== 'string' || !/^[A-Z0-9][A-Z0-9-]{2,99}$/i.test(room)) {
      throw new RbsError('INVALID_ROOM', 'Use a room code such as E2-03-07-DR209.');
    }
    const query = { room: room.toUpperCase(), date, from, to };
    return { query, task: page => roomSchedule(page, query) };
  },
  bookings({ filter } = {}) {
    const query = { filter: bookingStatus(filter) };
    return { query, task: page => listBookings(page, query.filter) };
  },
};
