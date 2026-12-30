import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findQuery, findRooms } from '../core/rooms.js';
import { createService } from '../server/service.js';
import { place } from '../shared/rooms.js';

const now = new Date('2026-12-04T04:00:00Z');
const window = { date: '2026-12-10', from: '14:00', to: '15:00' };

// Every room is free for the whole window unless `late` names it.
function fakePortal(names, late = []) {
  const rooms = names.map(name => ({ RSRC_ID: name, RSRC_NAME: name, CAPACITY: 6, IS_PERMITTED: true, IS_BOOKABLE: true }));
  const slots = names.flatMap(id => ['14:00', '14:30']
    .map(start => ({ id, start, status: late.includes(id) && start === '14:00' ? 3 : 1 })));
  return { evaluate: async (_script, input) => {
    if (typeof input === 'string') return slots;
    if (input.path === '/SRB001/SearchSRB001List') return { body: JSON.stringify(rooms) };
    if (input.path.startsWith('/Common/GetBuildingList')) {
      return { body: JSON.stringify(['Z1', 'Z2', 'Z3'].map(name => ({ NAME: name, BLDNG_ID: name }))) };
    }
    return { body: input.path === '/MRB002/ResourceReload' ? '<html></html>' : '[]' };
  } };
}

const names = ['Z1-02-01-DR1', 'Z1-05-01-DR1', 'Z1-05-02-DR2', 'Z1-07-01-DR1', 'Z1-HALL', 'Z2-05-01-DR1', 'Z3-01-01-DR1'];
const ranked = async (input, late) => (await findRooms(fakePortal(names, late), findQuery({ ...window, duration: 30, ...input }, now)))
  .rooms.map(({ room, levels_away }) => [room, levels_away]);

test('reads building and level from codes and court names', () => {
  assert.deepEqual(place('z1'), { building: 'Z1', level: undefined });
  assert.deepEqual(place('Z1-05'), { building: 'Z1', level: 5 });
  assert.deepEqual(place('Z1-05-01-LT1'), { building: 'Z1', level: 5 });
  assert.deepEqual(place('Z1-04-002 Badminton Court 10'), { building: 'Z1', level: 4 });
  assert.deepEqual(place('Z1-HALL'), { building: 'Z1', level: undefined });
});

test('checks near and leaves the query alone without it', () => {
  assert.equal(findQuery({ ...window, near: 'z1-05-01-lt1' }, now).near, 'Z1-05-01-LT1');
  assert.ok(!('near' in findQuery(window, now)));
  for (const near of ['', 'Z', 'Z1 05', 'Z1_05', 'Z'.repeat(100), 5, null, ['Z1']]) {
    assert.throws(() => findQuery({ ...window, near }, now), { code: 'INVALID_NEAR' });
  }
});

test('ranks by building, then levels apart, then the usual order', async () => {
  assert.deepEqual(await ranked({ near: 'Z1-05-09-LT1' }, ['Z1-05-01-DR1']), [
    ['Z1-05-02-DR2', 0], ['Z1-05-01-DR1', 0], ['Z1-07-01-DR1', 2], ['Z1-02-01-DR1', 3], ['Z1-HALL', undefined],
    ['Z2-05-01-DR1', undefined], ['Z3-01-01-DR1', undefined],
  ]);
});

test('a building alone gives no levels_away', async () => {
  assert.deepEqual(await ranked({ near: 'z2' }), [['Z2-05-01-DR1', undefined],
    ...names.filter(name => !name.startsWith('Z2')).map(name => [name, undefined])]);
});

test('other buildings follow the order they were given', async () => {
  const rooms = await ranked({ near: 'Z1-02', buildings: ['z3', 'z1', 'z2'] });
  assert.deepEqual(rooms.slice(-2).map(([room]) => room), ['Z3-01-01-DR1', 'Z2-05-01-DR1']);
  assert.equal(rooms[0][0], 'Z1-02-01-DR1');
});

test('without near the result is as before', async () => {
  const result = await ranked({ buildings: ['Z3', 'Z2', 'Z1'] }, ['Z1-02-01-DR1']);
  assert.deepEqual(result, [...names.slice(1), names[0]].map(name => [name, undefined]));
});

test('court names are ranked too', async () => {
  const courts = ['Z1-02-001 Badminton Court 1', 'Z1-04-002 Badminton Court 10', 'Z2-04-001 Badminton Court 1'];
  const query = findQuery({ ...window, near: 'Z1-04', kind: 'badminton' }, now);
  const { rooms } = await findRooms(fakePortal(courts), query);
  assert.deepEqual(rooms.map(entry => [entry.room, entry.levels_away]),
    [[courts[1], 0], [courts[0], 2], [courts[2], undefined]]);
});

test('ranking happens before the service cuts the list', async () => {
  const many = Array.from({ length: 25 }, (_, i) => `Z1-01-${String(i + 1).padStart(2, '0')}-DR1`);
  const page = fakePortal([...many, 'Z2-03-01-DR1']);
  const service = createService({ session: { run: task => task(page), close: async () => {} } });
  const date = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const { results: [near, plain] } = await service.plan({ items: [
    { ...window, date, near: 'Z2' }, { ...window, date },
  ] });
  assert.equal(near.rooms[0].room, 'Z2-03-01-DR1');
  assert.equal(near.rooms.length, 20);
  assert.ok(!plain.rooms.some(entry => entry.room === 'Z2-03-01-DR1'));
});
