// Requests sent from inside the signed-in RBS page. All are reads except BookingSaving and SaveToCancel.
import { ORIGIN, RbsError } from '../shared/config.js';
import { portalDate } from '../shared/time.js';
import { timed } from '../shared/timing.js';
import { kindOf } from '../shared/kinds.js';

export const SEARCH_CAP = 60;

const READ_PATHS = new Set([
  '/Common/GetCampusListExcludeOldCampus',
  '/Common/GetBuildingListExcludeOldBuilding',
  '/SRB001/GetBuildingListFilter',
  '/SRB001/SearchSRB001List',
  '/MRB001/CheckParentChildRelation',
  '/MRB002/ResourceReload',
  '/SRB001/GetTimeSlotListByresidNdatetime',
  '/SRB001/CheckSingleBookingRule', // RBS's rule check before its confirmation box. Saves nothing.
  '/SRB001/GetPermissionByIDs',
  '/DHB001/GetDashBoardDataByStatus',
  '/common/EncryptDecryptFunc', // Used by core/cancel.js to build the cancel page's address.
  '/DHB001/SaveToCancel', // CANCELS. Used only by core/cancel.js. Never repeat it.
  // Used only by core/book.js:
  '/SRB001/NormalBookingConfirmation', // Fills the confirmation box. Saves nothing.
  '/SRB001/BookingSaving', // BOOKS. Never repeat it.
]);

export async function post(page, path, data = {}, { text = false, keep } = {}) {
  if (!READ_PATHS.has(path)) throw new RbsError('BLOCKED_REQUEST', 'Only known requests are allowed.');
  const reply = await timed(path, () => page.evaluate(async ({ path, data, origin, keep }) => {
    const token = document.querySelector('input[name="__RequestVerificationToken"]')?.value;
    if (location.origin !== origin || !token) return { error: 'LOGIN_REQUIRED' };
    const body = new URLSearchParams({ __RequestVerificationToken: token });
    for (const [key, value] of Object.entries(data)) {
      if (Array.isArray(value)) value.forEach(item => body.append(`${key}[]`, String(item)));
      else body.set(key, value == null ? '' : String(value));
    }
    try {
      const response = await fetch(path, {
        method: 'POST', credentials: 'same-origin', redirect: 'manual', signal: AbortSignal.timeout(45_000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
        body: body.toString(),
      });
      if (response.type === 'opaqueredirect' || [401, 403].includes(response.status)) return { error: 'LOGIN_REQUIRED' };
      if (!response.ok) return { error: 'PORTAL_UNAVAILABLE' };
      let text = await response.text();
      // Only the named fields leave the page.
      if (keep) {
        const all = JSON.parse(text);
        text = JSON.stringify(typeof all === 'object' && all ?
          Object.fromEntries(keep.map(key => [key, all[key]])) : { result: all });
      }
      return { body: text };
    } catch {
      return { error: 'PORTAL_UNAVAILABLE' };
    }
  }, { path, data, origin: ORIGIN, keep }));

  if (reply.error === 'LOGIN_REQUIRED') throw new RbsError('LOGIN_REQUIRED', 'The RBS session has expired.');
  if (reply.error) throw new RbsError(reply.error, 'RBS did not answer the request. Try again shortly.');
  if (text) return reply.body;
  try {
    return JSON.parse(reply.body);
  } catch {
    throw new RbsError('UNEXPECTED_RESPONSE', 'RBS returned something unexpected. The site may have changed.');
  }
}

async function list(page, path, data) {
  const result = await post(page, path, data);
  if (!Array.isArray(result)) throw new RbsError('UNEXPECTED_RESPONSE', 'RBS changed the shape of its response.');
  return result;
}

function search(page, query, partition) {
  return list(page, '/SRB001/SearchSRB001List', {
    CapacityOperator: '', SingleCapacity: '', MinCapacity: '', MaxCapacity: '',
    campusID: partition.campusId ?? '', buildingID: partition.buildingId ?? '',
    bookingstatus: 'All', BookingStatus: 'All', faciequip: 'facilities', Search: query.room ?? kindOf(query.kind).search,
    ResourceType: kindOf(query.kind).resourceType, Location: '', LocationID: '',
    SearchDate: portalDate(query.date), SearchStartTime: query.from, SearchEndTime: query.to,
  });
}

const upper = value => String(value ?? '').trim().toUpperCase();

// RBS returns at most 60 rooms per search, so a full page is split by campus, then building.
export async function searchRooms(page, query) {
  const found = new Map();
  let truncated = false;
  let buildings;
  const allBuildings = async () => buildings ??= await list(page, '/Common/GetBuildingListExcludeOldBuilding');

  // Returns the room ids seen under this partition.
  async function visit(partition) {
    const rows = await search(page, query, partition);
    for (const row of rows) if (row.RSRC_ID) found.set(row.RSRC_ID, row);
    const ids = new Set(rows.map(row => row.RSRC_ID));
    if (rows.length < SEARCH_CAP) return ids;
    let children = [];
    if (!partition.buildingId && !partition.campusId) {
      children = (await list(page, '/Common/GetCampusListExcludeOldCampus'))
        .map(campus => ({ campusId: campus.CMPS_ID }));
    }
    if (!partition.buildingId && !children.length) {
      const inCampus = partition.campusId ?
        await list(page, '/SRB001/GetBuildingListFilter', { campusID: partition.campusId }) : await allBuildings();
      children = inCampus.map(building => ({ ...partition, buildingId: building.BLDNG_ID }));
    }
    const covered = new Set();
    for (const child of children) for (const id of await visit(child)) covered.add(id);
    // A room in the capped page but in no smaller search means the split lost rooms.
    if (!children.length || [...ids].some(id => !covered.has(id))) truncated = true;
    return new Set([...ids, ...covered]);
  }

  if (query.buildings?.length) {
    const known = await allBuildings();
    for (const name of query.buildings) {
      const building = known.find(entry => upper(entry.NAME) === upper(name));
      if (!building) throw new RbsError('UNKNOWN_BUILDING', `RBS has no building called "${name}".`);
      await visit({ buildingId: building.BLDNG_ID });
    }
  } else {
    await visit({});
  }
  return { rooms: [...found.values()], truncated };
}

// Returns Map(roomId -> [{ start, status }]). A room that could not be read is absent.
// One room goes through the same batch request as many: RBS's single-room request returned no usable slots.
export async function readSchedules(page, rows, query) {
  const schedules = new Map();
  const add = (id, slot) => schedules.set(id, [...(schedules.get(id) ?? []), slot]);
  const day = portalDate(query.date);

  for (let index = 0; index < rows.length; index += 10) {
    const batch = rows.slice(index, index + 10);
    await post(page, '/MRB001/CheckParentChildRelation', { RSRC_ID: batch.map(room => room.RSRC_ID) });
    const parameter = [{
      MRB002Date: day, MRB002StartTime: query.from, MRB002EndTime: query.to,
      ResourceList: batch.map(room => ({
        RSRC_ID: room.RSRC_ID, IS_SLD: room.IS_SLD, Event_Type: room.Event_Type, Disclaimer: room.DISCLAIMER,
      })),
    }];
    const html = await post(page, '/MRB002/ResourceReload',
      { parameter: JSON.stringify(parameter), bookingstatus: 'All', _rsrcCat: 'facilities' }, { text: true });
    for (const slot of await page.evaluate(parseSchedule, html)) add(slot.id, slot);
  }
  return schedules;
}

// Runs in the browser. The HTML is parsed detached, so its scripts never execute.
export function parseSchedule(html) {
  const document_ = new DOMParser().parseFromString(html, 'text/html');
  return [...document_.querySelectorAll('[data-slotstatus]')].map(element => {
    const data = element.dataset;
    const label = data.sltdesc || element.textContent.trim();
    return {
      id: data.rsrcid || element.closest('[data-rsrcid]')?.dataset.rsrcid,
      start: data.slot || data.slttime || label.split('-')[0].trim(),
      status: Number(data.slotstatus),
    };
  }).filter(slot => slot.id && slot.start);
}
