// Reading the day and time out of an RBS dashboard row.
import { clock, portalDate } from './time.js';

export const dayKey = value => {
  const found = String(value).match(/(\d{1,2})[\s-]+([A-Za-z]{3})[A-Za-z]*[\s-]+(\d{4})/);
  return found && `${Number(found[1])} ${found[2].toLowerCase()} ${found[3]}`;
};
const timesIn = value => [...String(value).matchAll(/(\d{1,2}):(\d{2})\s*([AP]M)?/gi)].map(([, hour, minute, half]) =>
  clock((half ? Number(hour) % 12 + (/p/i.test(half) ? 12 : 0) : Number(hour)) * 60 + Number(minute)));

// Does a dashboard row share any time with this day and window?
export function overlaps(row, { date, from, to }) {
  const when = `${row.date} ${row.time}`;
  const times = timesIn(when);
  return dayKey(when) === dayKey(portalDate(date)) && times[0] < to && from < times.at(-1) &&
    !/cancel|reject/i.test(row.status ?? '');
}

// Does a dashboard row describe exactly this room, day and time?
export function sameBooking(row, { room, date, from, to }) {
  const when = `${row.date} ${row.time}`;
  const times = timesIn(when);
  return String(row.room).toUpperCase().includes(room.toUpperCase()) &&
    dayKey(when) === dayKey(portalDate(date)) && times[0] === from && times.at(-1) === to &&
    !/cancel|reject/i.test(row.status);
}
