// A picture of every bookable discussion room for one day: one row per room, one cell per half hour.
import { readSchedules, searchRooms } from './portal.js';
import { describe, usable } from './rooms.js';
import { toSlots } from './slots.js';
import { clock, minutes, TIMEZONE } from './time.js';

const CELL = {
  available: 'free', pending_approval: 'taken', pending_supporter: 'taken', confirmed: 'taken',
  reserved: 'taken', closed: 'closed', unavailable: 'closed',
};

export async function readOverview(page, query) {
  const search = await searchRooms(page, query);
  const rows = search.rooms.filter(usable);
  const schedules = await readSchedules(page, rows, query);
  const starts = [];
  for (let time = minutes(query.from); time < minutes(query.to); time += 30) starts.push(clock(time));
  const rooms = rows.map(row => {
    const read = new Map(toSlots(schedules.get(row.RSRC_ID) ?? [], query.from, query.to)
      .map(slot => [slot.from, slot.status]));
    // A half hour that was not read is "unknown", never free.
    return { ...describe(row), cells: starts.map(start => CELL[read.get(start)] ?? 'unknown') };
  }).sort((a, b) => a.room.localeCompare(b.room));
  const cells = rooms.flatMap(room => room.cells);
  const status = !cells.some(cell => cell !== 'unknown') ? 'unverified' :
    cells.includes('unknown') || search.truncated ? 'partial' : 'complete';
  return { status, date: query.date, from: query.from, to: query.to, timezone: TIMEZONE, starts, rooms,
    truncated: search.truncated, checked_at: new Date().toISOString() };
}

const escape = value => String(value).replace(/[&<>"]/g, character => `&#${character.charCodeAt(0)};`);

export function overviewHtml({ date, from, to, status, starts, rooms, checked_at: checkedAt }) {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit' })
    .format(new Date(checkedAt));
  const day = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
    .format(new Date(`${date}T00:00:00Z`));
  const head = starts.map(start => `<th>${start.endsWith(':00') ? start.slice(0, 2) : ''}</th>`).join('');
  const body = rooms.map((room, index) => {
    const divider = index && rooms[index - 1].building !== room.building ? ' class="new"' : '';
    return `<tr${divider}><td class="name">${escape(room.room)} <small>${room.capacity ?? '?'}p</small></td>` +
      room.cells.map(cell => `<td class="${cell}">${cell === 'unknown' ? '?' : ''}</td>`).join('') + '</tr>';
  }).join('');
  return `<!doctype html><meta charset="utf-8"><style>
    body { margin: 0; padding: 12px; width: max-content; font: 13px/1.2 Arial, sans-serif; background: #fff; color: #111; }
    h1 { font-size: 18px; margin: 0 0 4px; } p { margin: 0 0 8px; color: #555; }
    table { border-collapse: collapse; } th { width: 30px; font-weight: normal; text-align: left; color: #555; }
    td { border: 1px solid #fff; height: 20px; text-align: center; }
    .name { text-align: left; white-space: nowrap; padding-right: 8px; border: 0; } small { color: #777; }
    .free { background: #2e9e5b; } .taken { background: #d9534f; } .closed { background: #c8c8c8; }
    .unknown { background: #ffd966; } tr.new td { border-top: 6px solid #fff; }
    i { display: inline-block; width: 12px; height: 12px; margin: 0 4px 0 12px; vertical-align: -2px; }
  </style>
  <h1>Discussion rooms, ${day}, ${from}-${to}</h1>
  <p>Read ${time}${status === 'complete' ? '' : '. INCOMPLETE: some rooms or times could not be read'}
    <i class="free"></i>free<i class="taken"></i>booked<i class="closed"></i>closed<i class="unknown"></i>not read</p>
  <table><tr><th></th>${head}</tr>${body}</table>`;
}

// Draws in a second tab, which is closed again. The signed-in tab is left alone.
export async function overview(page, query) {
  const result = await readOverview(page, query);
  const { rooms, starts, ...summary } = result;
  if (result.status === 'unverified') return summary;
  const sheet = await page.context().newPage();
  try {
    await sheet.setViewportSize({ width: 400, height: 300 }); // The picture grows to fit the table.
    await sheet.setContent(overviewHtml(result), { timeout: 10_000 });
    const png = await sheet.screenshot({ fullPage: true, timeout: 15_000 });
    return { ...summary, room_count: rooms.length,
      free_rooms: rooms.filter(room => room.cells.includes('free')).length, image: png.toString('base64') };
  } finally {
    await sheet.close().catch(() => {});
  }
}
