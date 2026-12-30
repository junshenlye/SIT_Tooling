import { RbsError } from '../shared/config.js';
import { readSchedules, searchRooms } from './portal.js';
import { kindOf, withKind } from '../shared/kinds.js';
import { place } from '../shared/rooms.js';
import { freeWindows, toSlots } from './slots.js';
import { minutes, TIMEZONE, validateWindow } from '../shared/time.js';

const text = value => String(value ?? '').trim();

export function findQuery({ date, from, to, duration, capacity = 0, buildings, near, kind }, now) {
  validateWindow({ date, from, to }, now);
  const span = minutes(to) - minutes(from);
  const length = duration ?? span;
  if (!Number.isInteger(length) || length < 30 || length % 30 || length > span) {
    throw new RbsError('INVALID_DURATION', 'Duration must be a multiple of 30 minutes that fits in the time range.');
  }
  if (!Number.isInteger(capacity) || capacity < 0) throw new RbsError('INVALID_CAPACITY', 'Capacity must be 0 or more.');
  if (buildings !== undefined && (!Array.isArray(buildings) || buildings.length > 32)) {
    throw new RbsError('INVALID_BUILDING', 'Give up to 32 building names.');
  }
  if (near !== undefined && (typeof near !== 'string' || !/^[A-Z0-9-]{2,99}$/i.test(near))) {
    throw new RbsError('INVALID_NEAR', 'Give a building such as E2, or a room code.');
  }
  return { date, from, to, duration: length, capacity, buildings: buildings?.map(text).filter(Boolean),
    ...(near && { near: near.toUpperCase() }), ...withKind(kind) };
}

// Discussion room codes start with their building. Courts and tables are grouped under their kind.
export const describe = (row, kind) => ({
  room: text(row.RSRC_NAME),
  building: kind && kind !== 'room' ? kindOf(kind).label : text(row.RSRC_NAME).split('-')[0],
  capacity: Number(row.CAPACITY) || null,
});

export const usable = row => row.IS_PERMITTED === true && row.IS_BOOKABLE === true;

// Same building first, then fewest levels apart. Distances between buildings are not known, so the
// others follow the order the buildings were asked for.
function nearness(room, { near, buildings = [] }) {
  const target = place(near);
  const at = place(room);
  if (at.building !== target.building) {
    return { rank: 1 + buildings.findIndex(name => name.toUpperCase() === at.building) };
  }
  const known = target.level !== undefined && at.level !== undefined;
  return { rank: -1, ...(known && { levels_away: Math.abs(at.level - target.level) }) };
}

// How many half hours of the window fall between the first and last one RBS listed.
function listedSpan(rows, query) {
  const times = rows.map(row => minutes(row.start)).filter(time => time >= minutes(query.from) && time + 30 <= minutes(query.to));
  return times.length ? (Math.max(...times) - Math.min(...times)) / 30 + 1 : 0;
}

export async function findRooms(page, query) {
  const search = await searchRooms(page, query);
  const bookable = search.rooms.filter(usable);
  const candidates = bookable.filter(row => (Number(row.CAPACITY) || 0) >= query.capacity);
  const expected = (minutes(query.to) - minutes(query.from)) / 30;
  const schedules = await readSchedules(page, candidates, query);
  const rooms = [];
  // With a size filter, a room of unknown size can be neither included nor ruled out.
  const unchecked = query.capacity ? bookable.filter(row => !Number(row.CAPACITY)).map(row => text(row.RSRC_NAME)) : [];
  let read = 0;
  for (const row of candidates) {
    const slots = toSlots(schedules.get(row.RSRC_ID) ?? [], query.from, query.to);
    // Courts and tables list only their opening hours, so half hours outside those are closed, not unread.
    const open = query.kind ? listedSpan(schedules.get(row.RSRC_ID) ?? [], query) : expected;
    if (!slots.length || slots.length < open || slots.some(slot => slot.status === 'unknown')) unchecked.push(text(row.RSRC_NAME));
    if (!slots.length) continue;
    read++;
    const free = freeWindows(slots, query.duration);
    if (free.length) rooms.push({ ...describe(row, query.kind), free });
  }
  const usual = (a, b) => a.free[0].from.localeCompare(b.free[0].from) || a.room.localeCompare(b.room);
  if (query.near) {
    const ranks = new Map(rooms.map(entry => [entry, nearness(entry.room, query)]));
    const apart = entry => ranks.get(entry).levels_away ?? Number.MAX_SAFE_INTEGER;
    rooms.sort((a, b) => ranks.get(a).rank - ranks.get(b).rank || apart(a) - apart(b) || usual(a, b));
    for (const entry of rooms) {
      const { levels_away } = ranks.get(entry);
      if (levels_away !== undefined) entry.levels_away = levels_away;
    }
  } else rooms.sort(usual);
  // Finding nothing to check is not the same as every room being taken.
  const nothingRead = !search.rooms.length || (candidates.length > 0 && !read);
  const status = nothingRead ? 'unverified' : unchecked.length || search.truncated ? 'partial' : 'complete';
  return {
    status, date: query.date, from: query.from, to: query.to, duration: query.duration, timezone: TIMEZONE,
    rooms, rooms_checked: read, unchecked, truncated: search.truncated, checked_at: new Date().toISOString(),
  };
}

export async function roomSchedule(page, query) {
  const search = await searchRooms(page, query);
  const row = search.rooms.find(entry => text(entry.RSRC_NAME).toUpperCase() === query.room.toUpperCase());
  if (!row) throw new RbsError('ROOM_NOT_FOUND', `RBS did not list "${query.room}" for that date and time.`);
  if (!usable(row)) throw new RbsError('ROOM_NOT_BOOKABLE', 'Your account cannot book that room.');
  const slots = toSlots((await readSchedules(page, [row], query)).get(row.RSRC_ID) ?? [], query.from, query.to);
  if (!slots.length) throw new RbsError('UNVERIFIED', 'RBS returned no schedule for that room.');
  return { ...describe(row, query.kind), date: query.date, from: query.from, to: query.to, timezone: TIMEZONE,
    slots, checked_at: new Date().toISOString() };
}
