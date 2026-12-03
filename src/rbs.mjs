import { bookingPath, dashboardPath, portal, portalUrl, readMap, TaskError } from './config.mjs';
import { authState, navigate, withRbsSession } from './session.mjs';
import { earliestRoomWindow, minutes } from './room-windows.mjs';
import { fetchAvailability } from './availability.mjs';

const timezone = 'Asia/Singapore';
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const roomCode = /\b([A-Z]+\d+)-[A-Z0-9-]+-DR\d+\b/i;

const slotStatus = Object.freeze({
  1: 'available', 2: 'pending_approval', 3: 'confirmed', 5: 'pending_supporter',
  6: 'reserved', 7: 'closed', 8: 'unavailable',
});

async function bookingPage(page) {
  if (new URL(page.url()).pathname !== bookingPath) await navigate(page, bookingPath);
  if (await authState(page) !== 'connected') {
    throw new TaskError('LOGIN_REQUIRED', 'Reconnect to SIT before using the RBS booking page.');
  }
}

export function rbsCatalog() {
  return withRbsSession(async page => {
    await bookingPage(page);
    const options = selector => page.locator(`${selector} option`).evaluateAll(items =>
      items.filter(option => option.value).map(option => option.textContent.trim()));
    return {
      resource_types: await options('#resourceType'),
      campuses: await options('#campus'),
      buildings: await options('#building'),
      start_times: await page.locator('#SearchHoursFrom option').allTextContents(),
      end_times: await page.locator('#SearchHoursTo option').allTextContents(),
      url: portalUrl(bookingPath),
    };
  });
}

export function normalizeRoomCard(text) {
  const match = text.match(roomCode);
  if (!match) return null;
  const capacity = text.match(/\bCapacity\s*:\s*(\d+)/i);
  return { room: match[0].toUpperCase(), building: match[1].toUpperCase(),
    capacity: capacity ? Number(capacity[1]) : null };
}

async function searchCandidates(page, params) {
  await bookingPage(page);
  await page.locator('#resourceType').selectOption({ label: 'Discussion Room' });
  const date = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric', timeZone: timezone,
  }).format(new Date(`${params.date}T00:00:00+08:00`));
  await page.locator('#searchSlotDate').evaluate((input, value) => {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, date);
  await page.locator('#SearchHoursFrom').selectOption({ label: params.start_time });
  await page.locator('#SearchHoursTo').selectOption({ label: params.end_time });
  await page.locator('#txtSubSearch').fill(params.room || '');

  const updates = '#divSearchContentResult';
  await page.locator(updates).evaluate(result => {
    result.removeAttribute('data-sit-tooling-updated');
    const observer = new MutationObserver(records => {
      const resultChanged = records.some(record => record.target.id === 'divRoomInfo' ||
        [...record.addedNodes].some(node => node.nodeType === Node.ELEMENT_NODE &&
          (node.id === 'divRoomInfo' || node.querySelector('#divRoomInfo') ||
           /no (?:matching )?(?:record|result|resource)s?\b/i.test(node.textContent))));
      if (!resultChanged) return;
      observer.disconnect();
      result.setAttribute('data-sit-tooling-updated', 'true');
    });
    observer.observe(result, { childList: true, subtree: true });
    window.setTimeout(() => observer.disconnect(), 15_000);
  });
  const [response] = await Promise.all([
    page.waitForResponse(reply => new URL(reply.url()).origin === portal.origin &&
      new URL(reply.url()).pathname.toLowerCase() === '/srb001/searchsrb001list', { timeout: 15_000 }),
    page.locator('#btnBookingMainSearch').click({ timeout: 5_000 }),
  ]);
  if (!response.ok() || await authState(page) !== 'connected') {
    throw new TaskError('UNVERIFIED_RESULT', 'RBS did not return an authenticated room search.');
  }
  await response.finished();
  const searchValues = new URLSearchParams(response.request().postData() || new URL(response.url()).search);
  if (![...searchValues.values()].some(value => value === date || value.startsWith(params.date))) {
    throw new TaskError('UNVERIFIED_RESULT', 'Could not verify the requested date in the RBS search request.');
  }
  await page.locator(`${updates}[data-sit-tooling-updated]`).waitFor({ state: 'attached', timeout: 5_000 });
  const cards = await page.locator('#divRoomInfo > div').allTextContents();
  const rooms = cards.map(normalizeRoomCard);
  if (rooms.some(room => !room)) throw new TaskError('UNVERIFIED_RESULT', 'Some room cards could not be read.');
  const emptyNotice = /no (?:matching )?(?:record|result|resource)s?(?: found)?\b/i;
  if (!rooms.length && !emptyNotice.test(await page.locator(updates).innerText())) {
    throw new TaskError('UNVERIFIED_RESULT', 'RBS showed neither room cards nor an explicit empty result.');
  }
  return rooms;
}

export function searchRooms(params) {
  validateWindow(params);
  if (params.room && !roomCode.test(params.room)) {
    throw new TaskError('INVALID_ROOM', 'Use an RBS discussion-room code such as W3-06-07-DR09.');
  }
  return withRbsSession(async page => {
    const started = performance.now();
    const rooms = await searchCandidates(page, params);
    return { date: params.date, from: params.start_time, to: params.end_time, timezone,
      status: 'candidates_only', result_cap_reached: rooms.length >= 60,
      candidates: rooms.filter(room => (!params.room || room.room === params.room.trim().toUpperCase()) &&
        (!params.buildings?.length || params.buildings.some(building => building.trim().toUpperCase() === room.building))),
      checked_at: new Date().toISOString(), search_ms: Math.round(performance.now() - started) };
  });
}

export function validateWindow({ date, start_time, end_time }) {
  const day = new Date(`${date}T00:00:00+08:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(+day) ||
      new Intl.DateTimeFormat('en-CA', { timeZone: timezone, dateStyle: 'short' }).format(day) !== date ||
      !timePattern.test(start_time) || !timePattern.test(end_time) || start_time >= end_time) {
    throw new TaskError('INVALID_WINDOW', 'Use a valid YYYY-MM-DD date and increasing 24-hour HH:MM times in Singapore time.');
  }
}

export function coversWindow(slots, start, end) {
  let coveredUntil = start;
  for (const slot of [...slots].sort((a, b) => a.start.localeCompare(b.start))) {
    if (slot.start > coveredUntil) return false;
    if (slot.end > coveredUntil) coveredUntil = slot.end;
    if (coveredUntil >= end) return true;
  }
  return false;
}

async function field(scope, spec) {
  const element = spec.selector ? scope.locator(spec.selector).first() : scope;
  const value = spec.attribute ? await element.getAttribute(spec.attribute, { timeout: 4_000 }) :
    await element.innerText({ timeout: 4_000 });
  if (!value?.trim()) throw new TaskError('UNVERIFIED_RESULT', 'An expected RBS field was empty.');
  return value.trim();
}

async function readView(page, config, view, params) {
  if (!view?.path || !view.readySelector || !view.rowSelector || !view.fields?.room) {
    throw new TaskError('RBS_MAP_REQUIRED', 'This authenticated RBS view needs a verified local map.');
  }
  const route = portalUrl(view.path.replaceAll('{date}', params?.date || ''));
  await navigate(page, route);
  if (await authState(page, config.authMarker) === 'login_required') {
    throw new TaskError('LOGIN_REQUIRED', 'The SIT session expired. Reconnect before retrying.');
  }
  const ready = page.locator(view.readySelector).first();
  await ready.waitFor({ state: 'visible', timeout: 8_000 });
  if (new URL(page.url()).origin !== portal.origin) {
    throw new TaskError('UNVERIFIED_RESULT', 'RBS redirected outside the portal.');
  }
  if (params && (!view.date || await field(page, view.date) !== params.date)) {
    throw new TaskError('UNVERIFIED_RESULT', 'The availability view did not confirm the requested date.');
  }
  const rows = await ready.locator(view.rowSelector).all();
  if (!rows.length && !(view.emptySelector && await ready.locator(view.emptySelector).first().isVisible())) {
    throw new TaskError('UNVERIFIED_RESULT', 'No RBS rows or verified empty state were found.');
  }
  const results = [];
  for (const row of rows) {
    const values = await Promise.all(Object.entries(view.fields).map(async ([name, spec]) => [name, await field(row, spec)]));
    results.push(Object.fromEntries(values));
  }
  return results;
}

export function snapshotRooms(params) {
  if (!readMap().availability) return fetchAvailability(params, { limit: Infinity });
  return scanRooms(params);
}

export function findRooms(params) {
  return fetchAvailability(params);
}

async function scanRooms(params) {
  validateWindow(params);
  const duration = params.duration_minutes ?? minutes(params.end_time) - minutes(params.start_time);
  const capacity = params.min_capacity ?? 0;
  if (!Number.isInteger(duration) || duration < 1 || duration > minutes(params.end_time) - minutes(params.start_time)) {
    throw new TaskError('INVALID_DURATION', 'The requested duration must fit inside the search window.');
  }
  if (!Number.isInteger(capacity) || capacity < 0) throw new TaskError('INVALID_CAPACITY', 'Use a nonnegative minimum capacity.');

  return withRbsSession(async (page, config) => {
    const views = config.availability;
    if (!Array.isArray(views) || !views.length || views.some(view => !view.location || !view.freeStatuses?.length ||
        !['start', 'end', 'status'].every(key => view.fields?.[key]))) {
      throw new TaskError('RBS_MAP_REQUIRED', 'Discussion-room availability needs an authenticated RBS view map.');
    }
    const rooms = [];
    const checked = [];
    const missing = [];
    let unknownCapacity = 0;
    const seen = new Set();
    for (const view of views) {
      try {
        const slots = await readView(page, config, view, params);
        const byRoom = new Map();
        for (const slot of slots) {
          if (!timePattern.test(slot.start) || !timePattern.test(slot.end) || slot.start >= slot.end) {
            throw new TaskError('UNVERIFIED_RESULT', 'RBS returned an unrecognized slot time.');
          }
          const available = /^\d+$/.test(slot.status) ? slotStatus[slot.status] === 'available' :
            view.freeStatuses.includes(slot.status);
          const roomSlots = byRoom.get(slot.room) || [];
          roomSlots.push({ ...slot, available });
          byRoom.set(slot.room, roomSlots);
        }
        for (const [room, slots] of byRoom) {
          const key = JSON.stringify([room, view.location]);
          if (seen.has(key)) continue;
          const window = earliestRoomWindow(slots, { ...params, duration_minutes: duration });
          if (!window) continue;
          const capacities = new Set(slots.map(slot => Number(slot.capacity)));
          const [seats] = capacities;
          const verifiedSeats = capacities.size === 1 && Number.isInteger(seats) && seats > 0 ? seats : null;
          if (capacity && verifiedSeats === null) { unknownCapacity++; continue; }
          if (capacity > (verifiedSeats ?? 0)) continue;
          rooms.push({ room, location: view.location });
          seen.add(key);
        }
        checked.push(view.location);
      } catch (error) {
        if (['LOGIN_REQUIRED', 'RBS_MAP_REQUIRED', 'INVALID_CONFIGURATION'].includes(error.code)) throw error;
        missing.push({ location: view.location, status: error.code || 'UNVERIFIED_RESULT' });
      }
    }
    return { ...params, timezone, checked_at: new Date().toISOString(),
      status: missing.length || unknownCapacity ? (checked.length ? 'partial' : 'unverified') : 'complete',
      rooms, checked_locations: checked, missing_locations: missing };
  });
}

export function myBookings({ status = 'upcoming' } = {}) {
  return withRbsSession(async (page, config) => {
    if (config.myBookings) {
      return { bookings: await readView(page, config, config.myBookings), checked_at: new Date().toISOString() };
    }
    await navigate(page, dashboardPath);
    if (await authState(page) !== 'connected') {
      throw new TaskError('LOGIN_REQUIRED', 'Reconnect to SIT before reading your RBS bookings.');
    }
    const rows = page.locator('#tblDashBoard.dataTable tbody tr');
    await rows.first().waitFor({ state: 'attached', timeout: 12_000 });
    const tab = { upcoming: 1, pending: 2, past: 3 }[status];
    if (!tab) throw new TaskError('INVALID_STATUS', 'Choose upcoming, pending, or past.');
    if (status !== 'upcoming') {
      const oldRow = await rows.first().elementHandle();
      await page.locator(`#bookingStatusOption${tab}`).click();
      await oldRow.waitForElementState('hidden', { timeout: 12_000 });
      await rows.first().waitFor({ state: 'attached', timeout: 12_000 });
    }
    const records = await rows.evaluateAll(items => items.map(row => {
      if (row.cells.length === 1 && row.cells[0].classList.contains('dt-empty')) return null;
      const [room, date, time, , purpose, status, bookingId] = [...row.cells].map(cell => cell.innerText.trim());
      return { room, date, time, purpose, status, bookingId };
    }));
    const bookings = records.filter(Boolean);
    if (bookings.some(booking => !booking.bookingId)) {
      throw new TaskError('UNVERIFIED_RESULT', 'RBS changed the structure of the booking list.');
    }
    const pagination = await page.locator('#tblDashBoard_wrapper .dt-paging .next:not(.disabled)').count();
    return { bookings, status, more_pages: Boolean(pagination), checked_at: new Date().toISOString() };
  });
}

export function bookingPortal() {
  return { url: portalUrl(bookingPath), dashboard_url: portalUrl(dashboardPath), action: 'review_and_confirm_in_rbs' };
}
