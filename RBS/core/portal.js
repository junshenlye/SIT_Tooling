// Read-only requests, sent from inside the signed-in RBS page.
import { ORIGIN, RbsError } from './config.js';
import { portalDate } from './time.js';

export const SEARCH_CAP = 60;

const READ_PATHS = new Set([
  '/Common/GetCampusListExcludeOldCampus',
  '/Common/GetBuildingListExcludeOldBuilding',
  '/SRB001/GetBuildingListFilter',
  '/SRB001/SearchSRB001List',
  '/SRB001/GetTimeSlotListByresidNdatetime',
  '/MRB001/CheckParentChildRelation',
  '/MRB002/ResourceReload',
]);

export async function post(page, path, data = {}, { text = false } = {}) {
  if (!READ_PATHS.has(path)) throw new RbsError('BLOCKED_REQUEST', 'Only known read requests are allowed.');
  const reply = await page.evaluate(async ({ path, data, origin }) => {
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
      return { body: await response.text() };
    } catch {
      return { error: 'PORTAL_UNAVAILABLE' };
    }
  }, { path, data, origin: ORIGIN });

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
    bookingstatus: 'All', BookingStatus: 'All', faciequip: 'facilities', Search: query.room ?? '',
    ResourceType: 'Discussion Room', Location: '', LocationID: '',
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
export async function readSchedules(page, rows, query) {
  const schedules = new Map();
  const add = (id, slot) => schedules.set(id, [...(schedules.get(id) ?? []), slot]);
  const day = portalDate(query.date);

  for (let index = 0; index < rows.length; index += 10) {
    const batch = rows.slice(index, index + 10);
    if (batch.length === 1) {
      const [room] = batch;
      const slots = await list(page, '/SRB001/GetTimeSlotListByresidNdatetime', {
        rsrcID: room.RSRC_ID, rsrctypID: room.RSRC_TYP_ID, bookingstatus: 'All', SearchDate: day,
        SearchStartTime: query.from, SearchEndTime: query.to, BKG_RUL: room.IS_BKGRUL, IS_SLD_Resource: room.IS_SLD,
      });
      for (const slot of slots) add(room.RSRC_ID, { start: slot.SLT_Time, status: slot.SLT_STATUS });
      continue;
    }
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
