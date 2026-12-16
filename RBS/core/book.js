// Books one room for one unbroken block of half hours, the way RBS's page does it:
// rule check -> confirmation step -> save. The ONLY code here that changes anything on RBS.
// A save is sent at most once. "booked" is reported only once the booking is in the dashboard list.
import { listBookings } from './bookings.js';
import { RbsError } from '../shared/config.js';
import { post } from './portal.js';
import { prepare } from './rules.js';
import { clock, minutes, portalDate } from '../shared/time.js';
import { dayKey, sameBooking } from '../shared/rows.js';

// RBS asks for an extra "purpose category" for this one division, which is not supported here.
const NEEDS_CATEGORY = '04076423-4397-4128-91B6-E276C0970CD6';

export function bookQuery({ attendees, purpose }, query) {
  if (query.slots.some((slot, i) => i && minutes(slot) !== minutes(query.slots[i - 1]) + 30)) {
    throw new RbsError('INVALID_TIME', 'Book one unbroken block at a time.');
  }
  if (!Number.isInteger(attendees) || attendees < 1 || attendees > 100) {
    throw new RbsError('INVALID_ATTENDEES', 'Say how many people, 1 or more.');
  }
  const text = typeof purpose === 'string' ? purpose.trim() : '';
  if (text.length < 3 || text.length > 200) throw new RbsError('INVALID_PURPOSE', 'Give a purpose of 3 to 200 characters.');
  return { ...query, attendees, purpose: text };
}

export async function book(page, query, attempt = {}) {
  const from = query.slots[0];
  const to = clock(minutes(query.slots.at(-1)) + 30);
  const result = { date: query.date, from, to, attendees: query.attendees };
  // If the caller runs this again after a save was sent, nothing more is sent.
  if (attempt.sent) return { ...result, status: 'unconfirmed' };

  const ready = await prepare(page, query);
  Object.assign(result, { room: ready.head.room, credits_minutes: ready.head.credits_minutes });
  const refused = reason => ({ ...result, status: 'refused', reason });
  if (ready.verdict.verdict !== 'ok') return refused(ready.verdict.reason ?? 'unknown');
  const { room, list } = ready;
  if (room.CAPACITY && query.attendees > Number(room.CAPACITY)) return refused('capacity');
  if (room.IS_SUPT) return refused('supporter');

  const ids = { RSRC_ID: room.RSRC_ID, RSRC_TYP_ID: room.RSRC_TYP_ID };
  const { permission } = await post(page, '/SRB001/GetPermissionByIDs', ids);
  const mine = Array.isArray(permission) ? permission : [];
  if (!mine.some(entry => entry.PRMSN === 1)) return refused('permission');

  // `keep` drops the rest inside the browser: this reply also lists thousands of people and their emails.
  const confirmation = await post(page, '/SRB001/NormalBookingConfirmation', {
    ...ids, SearchDate: portalDate(query.date), SlotList: JSON.stringify(list),
    APPRV_EXEMP: mine.some(entry => entry.APPRV_EXEMP === true),
    SUPPT_EXEMP: mine.some(entry => entry.SUPPT_EXEMP === true),
    checkReorNot: 0, IS_IN4SIT: room.IS_IN4SIT, IS_SUPT: room.IS_SUPT, IS_APPRVL: room.IS_APPRVL,
  }, { keep: ['bookingType', 'AvailableSlotList', 'ConflictSlotList', 'numSppt', 'overwrite', 'RSRC_DIV_ID', 'status'] });
  const offered = confirmation.AvailableSlotList;
  if (confirmation.bookingType !== 'normalbooking' || confirmation.status === 'parentchildrsrc' ||
    !Array.isArray(offered) || offered.length !== 1 || dayKey(offered[0].SlotDate) !== dayKey(portalDate(query.date)) ||
    confirmation.ConflictSlotList?.length || confirmation.overwrite) return refused('confirmation');
  if (confirmation.numSppt) return refused('supporter');
  if (String(confirmation.RSRC_DIV_ID).toUpperCase() === NEEDS_CATEGORY) return refused('category');

  // From here on, nothing throws: an unclear outcome is reported as unclear and never repeated.
  attempt.sent = true;
  let answer;
  try {
    answer = (await post(page, '/SRB001/BookingSaving', {
      RSRC_TYP_ID: room.RSRC_TYP_ID, NUM_ATTND: query.attendees, Event_Type: '', Event_TypeText: '', Acad_Text: '',
      Purpose: query.purpose, supptList: '[]', OVERWRITE: '0', slcPurpose: '',
    }, { keep: ['result'] })).result;
  } catch {
    answer = undefined; // It may or may not have been saved: the list below decides.
  }
  if (answer === 'doublebooking') return refused('doublebooking');
  try {
    // Courts and tables need approval, so a new one may be listed as pending.
    for (const tab of query.kind ? ['upcoming', 'pending'] : ['upcoming']) {
      const { bookings } = await listBookings(page, tab);
      const made = bookings.find(row => sameBooking(row, { room: result.room, date: query.date, from, to }));
      if (made) return { ...result, status: 'booked', state: made.status };
    }
  } catch { /* reported as unconfirmed */ }
  return { ...result, status: answer === undefined || answer === 'success' ? 'unconfirmed' : 'refused',
    ...(answer && answer !== 'success' && { reason: 'rbs' }) };
}
