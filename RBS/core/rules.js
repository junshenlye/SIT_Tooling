// Asks RBS whether chosen half hours break its booking rules. This is the check its own page runs before
// showing the confirmation box. Nothing is reserved or saved.
import { RbsError } from '../shared/config.js';
import { leavesLoneGap } from '../shared/gap.js';
import { kindOf } from '../shared/kinds.js';
import { post, searchRooms } from './portal.js';
import { describe, usable } from './rooms.js';
import { clock, minutes, portalDate } from '../shared/time.js';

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

// A room's slot list for one day, as its page loads it. It also carries your remaining allowance.
function slotRows(page, room, query) {
  return post(page, '/SRB001/GetTimeSlotListByresidNdatetime', {
    rsrcID: room.RSRC_ID, rsrctypID: room.RSRC_TYP_ID, bookingstatus: 'All', SearchDate: portalDate(query.date),
    SearchStartTime: query.from, SearchEndTime: query.to, BKG_RUL: room.IS_BKGRUL, IS_SLD_Resource: room.IS_SLD,
  });
}

// Minutes you can still book, as RBS's page shows them: -1 means no limit applies, other negatives mean none.
export function creditsLeft(rows) {
  const value = rows.at(-1)?.Quota;
  const credits = Number(value);
  if (value == null || value === '' || !Number.isFinite(credits) || credits === -1) return undefined;
  return Math.max(0, credits);
}

const TAKEN = new Set([2, 3, 5, 6]); // Pending, confirmed and reserved slot statuses.

// Applies the gap habit to the room's own slot list, one cell per half hour from its first row to its last.
export function strandsHalfHour(rows, slots) {
  const at = new Map(rows.map(row => [minutes(colon(hhmm(row.SLT_Time))), Number(row.SLT_STATUS)]));
  const cells = [];
  const chosen = [];
  for (let time = Math.min(...at.keys()); time <= Math.max(...at.keys()); time += 30) {
    cells.push(at.get(time) === 1 ? 'free' : TAKEN.has(at.get(time)) ? 'taken' : 'other');
    chosen.push(slots.includes(clock(time)));
  }
  return leavesLoneGap(cells, chosen);
}

// For showing alongside a day. If it cannot be read the day is still useful, so the failure is not passed on.
export async function readCredits(page, room, query) {
  try {
    const rows = await slotRows(page, room, query);
    return Array.isArray(rows) ? creditsLeft(rows) : undefined;
  } catch (error) {
    if (error.code === 'LOGIN_REQUIRED') throw error;
    return undefined;
  }
}

// Finds the room, ticks the slots and asks RBS about them. Shared by the check and by booking.
export async function prepare(page, query) {
  const search = await searchRooms(page, query);
  const room = search.rooms.find(row => String(row.RSRC_NAME).trim().toUpperCase() === query.room.toUpperCase());
  if (!room) throw new RbsError('ROOM_NOT_FOUND', `RBS did not list "${query.room}" for that date and time.`);
  if (!usable(room)) throw new RbsError('ROOM_NOT_BOOKABLE', 'Your account cannot book that room.');
  const date = portalDate(query.date);
  const rows = await slotRows(page, room, query);
  if (!Array.isArray(rows) || !rows.length) throw new RbsError('UNVERIFIED', 'RBS returned no slots for that room.');
  const head = { ...describe(room, query.kind), date: query.date, slots: query.slots, checked_at: new Date().toISOString() };
  const list = slotList(rows, query.slots);
  if (!list) return { head, room, verdict: { verdict: 'refused', reason: 'taken' } };
  if (kindOf(query.kind).gapRule && strandsHalfHour(rows, query.slots)) return { head, room, verdict: { verdict: 'refused', reason: 'lone_gap' } };
  const last = rows.at(-1);
  const credits = creditsLeft(rows);
  if (credits !== undefined) head.credits_minutes = credits;
  const reply = await post(page, '/SRB001/CheckSingleBookingRule', {
    checkReorNot: 0, RSRC_ID: room.RSRC_ID, RSRC_TYP_ID: room.RSRC_TYP_ID, DateList: JSON.stringify([date]),
    Date: date, SlotList: JSON.stringify(list), MaxBkgRuleVal: last.AllowMaxNumBooking, IS_SLD: room.IS_SLD,
    IS_StudentLeader: last.IS_StudentLeader,
  });
  return { head, room, list, verdict: verdict(reply) };
}

export async function checkSlots(page, query) {
  const { head, verdict: answer } = await prepare(page, query);
  return { ...head, ...answer };
}
