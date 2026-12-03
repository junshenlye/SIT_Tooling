import assert from 'node:assert/strict';
import { test } from 'node:test';
import { availabilityQuery, summarizeAvailability } from '../src/availability.mjs';
import fetcher from '../src/fetcher/fetcher.cjs';

const params = { date: '2028-02-29', start_time: '14:00', end_time: '16:00', duration_minutes: 60, min_capacity: 8 };

test('builds bounded queries for campus, area, and exact-room searches', () => {
  assert.equal(availabilityQuery(params).scope.kind, 'campus');
  assert.deepEqual(availabilityQuery({ ...params, buildings: [' E2 ', 'E2'] }).scope,
    { kind: 'area', buildings: ['E2'] });
  assert.equal(availabilityQuery({ ...params, room: 'E2-03-07-DR209' }).scope.kind, 'room');
  assert.throws(() => availabilityQuery({ ...params, duration_minutes: 150 }), { code: 'INVALID_DURATION' });
  assert.throws(() => availabilityQuery({ ...params, room: 'E2-03-07-DR209', buildings: ['E2'] }), { code: 'INVALID_SCOPE' });
});

test('batch fetcher joins available slots, preserves missing coverage, and returns compact results', async () => {
  const { RbsFetcher } = fetcher;
  const ids = ['a', 'b', 'c'];
  const endpoints = [];
  const page = { evaluate: async (_evaluateInBrowser, args) => {
    if (!args.endpoint) {
      return { parsedRoomIds: ['a', 'b'], rows: [
        { roomId: 'a', start: '14:00', status: 1 }, { roomId: 'a', start: '14:30', status: 1 },
        { roomId: 'b', start: '14:00', status: 1 }, { roomId: 'b', start: '14:30', status: 3 },
      ] };
    }
    endpoints.push(args.endpoint);
    const payloads = {
      '/Common/GetCampusListExcludeOldCampus': [],
      '/Common/GetBuildingListExcludeOldBuilding': [],
      '/SRB001/GetResourceTypeNameListForBooking': [{ RSRC_TYP_NAME: 'Discussion Room' }],
      '/SRB001/SearchSRB001List': ids.map((id, index) => ({ RSRC_ID: id,
        RSRC_NAME: `${index < 2 ? 'E2' : 'W3'}-03-07-DR${index + 1}`, CAPACITY: 8,
        IS_PERMITTED: true, IS_BOOKABLE: true })),
      '/MRB001/CheckParentChildRelation': [],
      '/MRB002/ResourceReload': '<html></html>',
    };
    const payload = payloads[args.endpoint];
    assert.notEqual(payload, undefined);
    return { status: 200, text: typeof payload === 'string' ? payload : JSON.stringify(payload) };
  } };
  const result = summarizeAvailability(await new RbsFetcher(page).snapshot(availabilityQuery(params)));
  assert.equal(endpoints.filter(path => path === '/MRB002/ResourceReload').length, 1);
  assert.equal(result.status, 'partial');
  assert.equal(result.total_matches, 1);
  assert.deepEqual(result.rooms, [{ room: 'E2-03-07-DR1', location: 'E2', capacity: 8, start: '14:00', end: '15:00' }]);
  assert.deepEqual(result.missing_locations, [{ location: 'W3', status: 'SLOTS_UNVERIFIED' }]);
  assert.ok(!JSON.stringify(result).includes('statusCode'));
});
