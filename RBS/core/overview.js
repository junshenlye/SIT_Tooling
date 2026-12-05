// A picture of every bookable discussion room for one day: one row per room, one cell per half hour.
import { readSchedules, searchRooms } from './portal.js';
import { describe, usable } from './rooms.js';
import { readCredits } from './rules.js';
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
  // The allowance is yours, not the room's, so one room is enough to read it.
  const credits = rows.length ? await readCredits(page, rows[0], query) : undefined;
  return { status, date: query.date, from: query.from, to: query.to, timezone: TIMEZONE, starts, rooms,
    ...(credits !== undefined && { credits_minutes: credits }),
    truncated: search.truncated, checked_at: new Date().toISOString() };
}

const escape = value => String(value).replace(/[&<>"]/g, character => `&#${character.charCodeAt(0)};`);

// RBS names rooms building-level-unit-room: "E6-04-05-DR303" is room DR303 on level 4 of E6.
export function level({ room }) {
  const parts = room.split('-');
  return parts.length < 4 ? undefined : parts[1].replace(/^0+(?=.)/, '');
}

// "L4 DR303" within a building's picture and buttons, unless two rooms would then look alike.
export function shortNames(rooms) {
  const short = room => level(room) ? `L${level(room)} ${room.room.split('-').at(-1)}` : room.room;
  return rooms.map(room => rooms.filter(other => short(other) === short(room)).length > 1 ? room.room : short(room));
}

// One building per picture: large enough to read on a phone without zooming.
export function overviewHtml({ date, status, starts, rooms, checked_at: checkedAt }, building) {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit' })
    .format(new Date(checkedAt));
  const day = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
    .format(new Date(`${date}T00:00:00Z`));
  const hour = start => start.endsWith(':00') ? ' class="hour"' : '';
  // An hour's label spans its two half hours.
  const head = starts.map((start, index) => {
    if (index && !start.endsWith(':00')) return '';
    const span = start.endsWith(':00') && index + 1 < starts.length ? 2 : 1;
    return `<th colspan="${span}">${start.endsWith(':00') ? start.slice(0, 2) : ''}</th>`;
  }).join('');
  const shown = rooms.filter(room => room.building === building);
  const names = shortNames(shown);
  // A space between levels.
  const body = shown.map((room, index) =>
    `<tr${index && level(shown[index - 1]) !== level(room) ? ' class="level"' : ''}>` +
    `<td class="name">${escape(names[index])}</td>` +
    room.cells.map((cell, i) => `<td${hour(starts[i])}><b class="${cell}">${cell === 'unknown' ? '?' : ''}</b></td>`)
      .join('') + '</tr>').join('');
  return `<!doctype html><meta charset="utf-8"><style>
    body { margin: 0; padding: 28px; width: 944px; font: 24px/1 -apple-system, Arial, sans-serif;
      background: #fff; color: #16181d; }
    h1 { font-size: 40px; margin: 0 0 14px; } p { margin: 0 0 22px; color: #6b7280; }
    table { width: 100%; table-layout: fixed; border-collapse: collapse; }
    col.name { width: 170px; } th { font-size: 20px; font-weight: 500; text-align: left; color: #6b7280;
      padding: 0 0 8px 3px; }
    td { padding: 3px 1px; } td.hour { padding-left: 4px; }
    td.name { padding: 0; font-weight: 600; white-space: nowrap; overflow: hidden; font-size: 23px; }
    tr.level td { padding-top: 22px; } tr.level td.name { vertical-align: bottom; padding-bottom: 7px; }
    b { display: block; height: 32px; border-radius: 4px; text-align: center; line-height: 32px; font-size: 18px; }
    .free { background: #2fb56a; } .taken { background: #ee6c64; } .closed { background: #d7dae0; }
    .unknown { background: #ffd35c; }
    i { display: inline-block; width: 20px; height: 20px; border-radius: 4px; margin: 0 8px 0 22px;
      vertical-align: -3px; }
  </style>
  <h1>${escape(building)} · ${day}</h1>
  <p>Read ${time}<i class="free"></i>free<i class="taken"></i>booked<i class="closed"></i>closed` +
    `${status === 'complete' ? '' : '<i class="unknown"></i>not read (incomplete)'}</p>
  <table><colgroup><col class="name">${'<col>'.repeat(starts.length)}</colgroup>
  <tr><th></th>${head}</tr>${body}</table>`;
}

// Draws in a second tab, which is closed again. The signed-in tab is left alone.
// Returns the cells as well, so a client can offer times without reading RBS again.
export async function overview(page, query) {
  const result = await readOverview(page, query);
  if (result.status === 'unverified') return { ...result, rooms: [], images: [] };
  const sheet = await page.context().newPage();
  try {
    await sheet.setViewportSize({ width: 1000, height: 200 }); // The picture grows to fit the table.
    const images = [];
    for (const building of new Set(result.rooms.map(room => room.building))) {
      await sheet.setContent(overviewHtml(result, building), { timeout: 10_000 });
      const png = await sheet.screenshot({ fullPage: true, timeout: 15_000 });
      images.push({ building, image: png.toString('base64') });
    }
    return { ...result, images };
  } finally {
    await sheet.close().catch(() => {});
  }
}
