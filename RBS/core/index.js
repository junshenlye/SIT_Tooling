// The only entry point for interfaces. Input is checked before a browser starts.
import { bookingStatus, listBookings } from './bookings.js';
import { RbsError } from './config.js';
import { findQuery, findRooms, roomSchedule } from './rooms.js';
import { unlock } from './login.js';
import { signOut, withSession } from './session.js';
import { validateWindow } from './time.js';

export { RbsError, signOut };

export async function unblock() {
  await unlock();
  return { status: 'unlocked', note: 'The next command may try your password again.' };
}

export const signIn = options => withSession(async () => ({ status: 'signed_in' }), options);

export async function status(options) {
  try {
    return await withSession(async () => ({ status: 'signed_in' }), { ...options, interactive: false });
  } catch (error) {
    if (error.code !== 'LOGIN_REQUIRED') throw error;
    return { status: 'signed_out' };
  }
}

export async function find(input, options) {
  const query = findQuery(input);
  return withSession(page => findRooms(page, query), options);
}

export async function schedule({ room, date, from, to }, options) {
  validateWindow({ date, from, to });
  if (!/^[A-Z0-9][A-Z0-9-]{2,99}$/i.test(room ?? '')) {
    throw new RbsError('INVALID_ROOM', 'Use a room code such as E2-03-07-DR209.');
  }
  return withSession(page => roomSchedule(page, { room, date, from, to }), options);
}

export async function bookings({ filter } = {}, options) {
  const chosen = bookingStatus(filter);
  return withSession(page => listBookings(page, chosen), options);
}
