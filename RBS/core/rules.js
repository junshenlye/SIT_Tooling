// Asks RBS whether chosen half hours break its booking rules. This is the check its own page runs before
// showing the confirmation box. Nothing is reserved or saved.
import { RbsError } from './config.js';
import { post, searchRooms } from './portal.js';
import { describe, usable } from './rooms.js';
import { clock, minutes, portalDate } from './time.js';

// The replies RBS's own page understands. Anything else is "unknown", never "ok".
const REFUSALS = {
  CheckMinBookingGap: 'gap', CheckMinBookingPeriod: 'notice', CheckMaxNumOfBooking: 'max_bookings',
  CheckQuota: 'credits', quotafail: 'credits', checkAvlSlotsSequence: 'sequence',
  LMSBookingRuleChecking: 'certificate', noAvlSlots: 'taken',
};

export function verdict(reply) {
  const code = typeof reply === 'string' ? reply : reply?._ret;
  if (code === 'true') return { verdict: 'ok' };
  if (!Object.hasOwn(REFUSALS, code)) return { verdict: 'unknown' };
  const value = reply.checkMinbkgGapVal ?? reply.checkMinBkgPeriodVal;
  return { verdict: 'refused', reason: REFUSALS[code], ...(value != null && { value: String(value) }) };
}

const hhmm = value => String(value ?? '').replace(':', '').padStart(4, '0');
const colon = value => `${value.slice(0, 2)}:${value.slice(2, 4)}`;

// The rows RBS's page would send for the ticked slots, or null if one of them is not listed as free.
export function slotList(rows, slots) {
  const first = hhmm(rows[0]?.SLT_Time);
  const picked = slots.map(slot => rows.find(row => hhmm(row.SLT_Time) === hhmm(slot)));
  if (picked.some(row => !row || Number(row.SLT_STATUS) !== 1)) return null;
  return picked.map(row => {
    const start = colon(hhmm(row.SLT_Time));
    return {
      SRNO: (minutes(start) - minutes(colon(first))) / 30 + 1,
      SLT_ID: row.SLT_ID, SLT_Time: start, SLT_Desc: `${start}-${clock(minutes(start) + 30)}`,
      encryptedSlotStatus: row.encryptedSlotStatus, SLT_STATUS: Number(row.SLT_STATUS),
      encryptedSLT_Time: row.encryptedSLT_Time,
    };
  });
}

export async function checkSlots(page, query) {
  const search = await searchRooms(page, query);
  const room = search.rooms.find(row => String(row.RSRC_NAME).trim().toUpperCase() === query.room.toUpperCase());
  if (!room) throw new RbsError('ROOM_NOT_FOUND', `RBS did not list "${query.room}" for that date and time.`);
  if (!usable(room)) throw new RbsError('ROOM_NOT_BOOKABLE', 'Your account cannot book that room.');
  const date = portalDate(query.date);
  const rows = await post(page, '/SRB001/GetTimeSlotListByresidNdatetime', {
    rsrcID: room.RSRC_ID, rsrctypID: room.RSRC_TYP_ID, bookingstatus: 'All', SearchDate: date,
    SearchStartTime: query.from, SearchEndTime: query.to, BKG_RUL: room.IS_BKGRUL, IS_SLD_Resource: room.IS_SLD,
  });
  if (!Array.isArray(rows) || !rows.length) throw new RbsError('UNVERIFIED', 'RBS returned no slots for that room.');
  const head = { ...describe(room), date: query.date, slots: query.slots, checked_at: new Date().toISOString() };
  const list = slotList(rows, query.slots);
  if (!list) return { ...head, verdict: 'refused', reason: 'taken' };
  const last = rows.at(-1);
  // RBS reports -1 where a room does not use credits.
  const credits = Number(last.Quota);
  if (Number.isFinite(credits) && credits >= 0) head.credits_minutes = credits;
  const reply = await post(page, '/SRB001/CheckSingleBookingRule', {
    checkReorNot: 0, RSRC_ID: room.RSRC_ID, RSRC_TYP_ID: room.RSRC_TYP_ID, DateList: JSON.stringify([date]),
    Date: date, SlotList: JSON.stringify(list), MaxBkgRuleVal: last.AllowMaxNumBooking, IS_SLD: room.IS_SLD,
    IS_StudentLeader: last.IS_StudentLeader,
  });
  return { ...head, ...verdict(reply) };
}
