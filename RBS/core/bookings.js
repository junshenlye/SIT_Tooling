// Your bookings, from the same data request the dashboard table is filled by.
import { RbsError } from '../shared/config.js';
import { post } from './portal.js';

// RBS's names for its dashboard tabs.
const TABS = { upcoming: 'current', pending: 'pending', past: 'confirmed' };

export function bookingStatus(status = 'upcoming') {
  if (!Object.hasOwn(TABS, status)) throw new RbsError('INVALID_STATUS', 'Choose upcoming, pending, or past.');
  return status;
}

// Needs a signed-in RBS page. Every booking comes back at once; the website pages them in the browser.
export async function listBookings(page, status) {
  const reply = await post(page, '/DHB001/GetDashBoardDataByStatus',
    { bookingStatus: TABS[status], resourceCategoryID: 1, resourceName: '' });
  const wrong = () => new RbsError('UNVERIFIED', 'RBS changed the layout of the booking list.');
  if (!Array.isArray(reply?.data) || reply.data.some(row => !Array.isArray(row) || row.length < 8)) throw wrong();
  // Cells may hold markup. It is parsed detached, so nothing in it runs.
  const rows = await page.evaluate(data => data.map(row => row.map(cell =>
    new DOMParser().parseFromString(String(cell ?? ''), 'text/html').body.textContent.trim())), reply.data);
  const bookings = rows.map(([room, date, time, , purpose, state, bookingId, action]) =>
    ({ room, date, time, purpose, status: state, bookingId, cancellable: status !== 'past' && action === bookingId }));
  if (bookings.some(booking => !booking.bookingId)) throw wrong();
  return { filter: status, bookings, checked_at: new Date().toISOString() };
}
