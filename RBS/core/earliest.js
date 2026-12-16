// The first day RBS will take a booking of this kind. RBS decides: its rule check is asked about a free
// half hour on each coming day until it stops answering "too soon". Nothing is reserved or saved.
import { readSchedules, searchRooms } from './portal.js';
import { usable } from './rooms.js';
import { checkSlots } from './rules.js';
import { toSlots } from './slots.js';
import { today } from '../shared/time.js';

const LOOK_AHEAD = 14;
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export async function earliestDay(page, { kind }, now = new Date()) {
  const first = today(now);
  let earliest = first;
  let notice;
  for (let n = 0; n < LOOK_AHEAD; n++) {
    const date = addDays(first, n);
    if (date < earliest) continue;
    const query = { kind, date, from: '07:00', to: '22:00' };
    const rooms = (await searchRooms(page, query)).rooms.filter(usable).slice(0, 10);
    if (!rooms.length) continue;
    const schedules = await readSchedules(page, rooms, query);
    let room;
    let slot;
    for (const row of rooms) {
      // The last free half hour of the day is the least likely to have passed already.
      slot = toSlots(schedules.get(row.RSRC_ID) ?? [], query.from, query.to).findLast(s => s.status === 'available');
      if (slot) { room = String(row.RSRC_NAME).trim(); break; }
    }
    if (!slot) continue; // Nothing free that day, so RBS cannot be asked about it.
    const answer = await checkSlots(page, { ...query, room: room.toUpperCase(), slots: [slot.from] });
    if (answer.verdict === 'refused' && answer.reason === 'notice') {
      notice = Number(answer.value) || notice;
      // RBS names the days of notice, which also rules out nearer days that happen to be full.
      earliest = [addDays(date, 1), addDays(first, notice || 0)].sort()[1];
    } else if (answer.verdict === 'ok') {
      break;
    }
  }
  return { kind: kind ?? 'room', earliest, ...(notice && { notice_days: notice }) };
}
