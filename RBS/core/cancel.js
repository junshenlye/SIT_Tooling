// Cancels one of your upcoming bookings the way RBS's dashboard does it. The cancellation is sent at most
// once, and "cancelled" is reported only once your booking list shows it. RBS keeps a cancelled booking in
// the list with a status such as "Cancelled With Penalty"; it may also drop it.
import { listBookings } from './bookings.js';
import { ORIGIN, RbsError } from '../shared/config.js';
import { post } from './portal.js';

const CANCEL_PAGE = '/DHB001/BookingCancel';

async function findBooking(page, bookingId) {
  for (const tab of ['upcoming', 'pending']) {
    const booking = (await listBookings(page, tab)).bookings.find(entry => entry.bookingId === bookingId);
    if (booking) return { ...booking, tab };
  }
}

export async function cancel(page, { bookingId, reason }, attempt = {}) {
  if (attempt.sent) return { bookingId, status: 'unconfirmed' };
  const booking = await findBooking(page, bookingId);
  if (!booking) return { bookingId, status: 'refused', reason: 'not_found' };
  const result = { bookingId, room: booking.room, date: booking.date, time: booking.time };
  const refused = why => ({ ...result, status: 'refused', reason: why });
  if (!booking.cancellable) return refused('not_cancellable');

  const encrypted = (await post(page, '/common/EncryptDecryptFunc',
    { _isEncrypt: 'true', _encryptData: bookingId, _decryptData: '' }, { text: true })).trim().replace(/^"|"$/g, '');
  if (!/^[^\s"'<>]{16,}$/.test(encrypted)) return refused('page');
  // Opening this page cancels nothing. The address is built exactly as RBS builds it.
  await page.goto(`${ORIGIN}${CANCEL_PAGE}?BKG_ID=${encrypted}&backOptionValue=1`, { waitUntil: 'domcontentloaded' });
  if (new URL(page.url()).pathname !== CANCEL_PAGE) throw new RbsError('LOGIN_REQUIRED', 'The RBS session has expired.');
  const shown = await page.evaluate(() => ({ id: document.querySelector('#bookingid')?.value,
    text: document.body.innerText + [...document.querySelectorAll('input:not([type=hidden])')].map(e => e.value).join(' ') }));
  // The page must be about the booking that was asked for.
  if (!shown.id || !shown.text.includes(booking.room) || !shown.text.includes(booking.date)) return refused('page');

  attempt.sent = true;
  let answer;
  try {
    answer = (await post(page, '/DHB001/SaveToCancel', { bookID: [shown.id], reason }, { text: true }))
      .trim().replace(/^"|"$/g, '');
  } catch {
    answer = undefined; // It may or may not have been cancelled: the list decides.
  }
  try {
    await page.goto(ORIGIN + '/SRB001/SRB001Page', { waitUntil: 'domcontentloaded' });
    const now = await findBooking(page, bookingId);
    if (!now) return { ...result, status: 'cancelled' };
    if (/cancelled/i.test(now.status)) return { ...result, status: 'cancelled', state: now.status };
  } catch {
    return { ...result, status: 'unconfirmed' };
  }
  return answer === 'fail' ? refused('rbs') : { ...result, status: 'unconfirmed' };
}
