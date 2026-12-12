import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { post, searchRooms } from '../core/portal.js';
import { findQuery, findRooms, roomSchedule } from '../core/rooms.js';
import { loadCookies, saveCookies } from '../core/session.js';
import { freeWindows, toSlots } from '../core/slots.js';
import { validateWindow } from '../shared/time.js';

const now = new Date('2026-12-04T04:00:00Z');
const query = findQuery({ date: '2026-12-10', from: '14:00', to: '15:00' }, now);

test('rejects past, impossible, and off-boundary windows', () => {
  const window = { date: '2026-12-04', from: '14:00', to: '15:00' };
  assert.doesNotThrow(() => validateWindow(window, now));
  assert.throws(() => validateWindow({ ...window, date: '2026-12-03' }, now), { code: 'INVALID_DATE' });
  assert.throws(() => validateWindow({ ...window, date: '2027-02-29' }, now), { code: 'INVALID_DATE' });
  assert.throws(() => validateWindow({ ...window, to: '14:15' }, now), { code: 'INVALID_TIME' });
  assert.throws(() => findQuery({ ...window, duration: 90 }, now), { code: 'INVALID_DURATION' });
});

test('a gap or contradictory status is never counted as free', () => {
  const rows = [{ start: '14:00', status: 1 }, { start: '15:00', status: 1 },
    { start: '15:30', status: 1 }, { start: '15:30', status: 3 }];
  const slots = toSlots(rows, '14:00', '16:00');
  assert.equal(slots.at(-1).status, 'unknown');
  assert.deepEqual(freeWindows(slots), [{ from: '14:00', to: '14:30' }, { from: '15:00', to: '15:30' }]);
  assert.deepEqual(freeWindows(slots, 60), []);
});

function fakePortal(rooms, slots) {
  return { evaluate: async (_script, input) => {
    if (typeof input === 'string') return slots; // parsed schedule HTML
    if (input.path === '/SRB001/SearchSRB001List') return { body: JSON.stringify(rooms) };
    return { body: input.path === '/MRB002/ResourceReload' ? '<html></html>' : '[]' };
  } };
}

const room = (id, extra) => ({ RSRC_ID: id, RSRC_NAME: `E2-01-01-DR${id}`, CAPACITY: 6,
  IS_PERMITTED: true, IS_BOOKABLE: true, ...extra });

test('reports free rooms and marks unread rooms as incomplete', async () => {
  const slots = ['14:00', '14:30'].map(start => ({ id: 'a', start, status: 1 }));
  const result = await findRooms(fakePortal([room('a'), room('b'), room('c', { IS_PERMITTED: false })], slots), query);
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.rooms.map(entry => entry.room), ['E2-01-01-DRa']);
  assert.deepEqual(result.unchecked, ['E2-01-01-DRb']);
});

test('an empty search is unverified, not fully booked', async () => {
  assert.equal((await findRooms(fakePortal([], []), query)).status, 'unverified');
});

test('refuses any request outside the read list', async () => {
  await assert.rejects(post({}, '/SRB001/SaveBooking'), { code: 'BLOCKED_REQUEST' });
});

test('keeps only RBS cookies, owner-only, for at most 24 hours', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sit-rbs-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'session.json');
  const cookie = { domain: 'rbs.singaporetech.edu.sg', name: '.AspNet.Cookies', value: 'test-only' };
  const context = { cookies: async () => [cookie, { ...cookie, name: 'other' },
    { ...cookie, domain: '.singaporetech.edu.sg' }] };
  await saveCookies(context, 1000, file);
  assert.deepEqual((await loadCookies(file, 2000)).cookies, [cookie]);
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(await loadCookies(file, 1000 + 24 * 60 * 60 * 1000), null);
  await assert.rejects(stat(file), { code: 'ENOENT' });
});

test('missing half hours make the answer partial', async () => {
  const result = await findRooms(fakePortal([room('a'), room('b')],
    ['a', 'b'].map(id => ({ id, start: '14:00', status: 1 }))),
    { ...query, duration: 30 });
  assert.equal(result.status, 'partial');
});

test('no room of the requested size is a complete answer', async () => {
  assert.equal((await findRooms(fakePortal([room('a')], []), { ...query, capacity: 100 })).status, 'complete');
});

test('rejects a start time that has passed today', () => {
  assert.throws(() => validateWindow({ date: '2026-12-04', from: '09:00', to: '13:00' }, now), { code: 'INVALID_TIME' });
});

test('a split that loses rooms is reported as truncated', async () => {
  const all = Array.from({ length: 70 }, (_, i) => room(`r${i}`));
  const page = { evaluate: async (_script, { path, data }) => ({ body: JSON.stringify(
    path === '/SRB001/SearchSRB001List' ? all.slice(0, data.campusID ? 40 : 60) :
    path === '/Common/GetCampusListExcludeOldCampus' ? [{ CMPS_ID: 1 }] : []) }) };
  assert.equal((await searchRooms(page, query)).truncated, true);
});

test('one room is read with the same request as many', async () => {
  const slots = [{ id: 'a', start: '14:00', status: 1 }];
  const result = await roomSchedule(fakePortal([room('a')], slots), { ...query, room: 'E2-01-01-DRa' });
  assert.deepEqual(result.slots.map(slot => slot.status), ['available']);
});
