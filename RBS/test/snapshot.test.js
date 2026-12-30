import assert from 'node:assert/strict';
import { test } from 'node:test';
import { days, freeRanges, snapshot } from '../mcp/snapshot.js';

const range = { date: '2027-03-01', until: '2027-03-07', buildings: ['E2'] };
const day = () => ({ status: 'complete', starts: ['09:00', '09:30', '10:00', '10:30'],
  rooms: [{ room: 'A', cells: ['free', 'free', 'taken', 'free'] }, { room: 'B', cells: ['taken', 'taken', 'taken', 'unknown'] }] });

test('free half hours become ranges, and short or unknown ones are left out', () => {
  assert.equal(freeRanges(day().starts, day().rooms[0].cells, 60), '09:00-10:00');
  assert.equal(freeRanges(day().starts, day().rooms[0].cells, 30), '09:00-10:00, 10:30-11:00');
  assert.equal(freeRanges(day().starts, day().rooms[1].cells, 30), '');
});

test('the range is limited and can be narrowed to weekdays', () => {
  assert.deepEqual(days({ ...range, weekdays: ['Mon'] }), [{ date: '2027-03-01', weekday: 'Mon' }]);
  for (const bad of [{ until: '2027-02-28' }, { until: '2027-04-15' }, { until: '2027-02-31' }]) {
    assert.throws(() => days({ ...range, ...bad }), { code: 'INVALID_DATE' });
  }
});

test('one read per day, and a day that fails is reported, not hidden', async () => {
  const calls = [];
  const result = await snapshot(async (route, input) => {
    calls.push([route, input.date]);
    if (input.date === '2027-03-02') throw Object.assign(new Error(), { code: 'TIMEOUT' });
    return day();
  }, { ...range, until: '2027-03-03' });
  assert.equal(calls.length, 3);
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.days[0].free, { A: '09:00-10:00' });
  assert.deepEqual(result.days[1], { date: '2027-03-02', weekday: 'Tue', status: 'not_read', reason: 'TIMEOUT' });
});

test('a sign-in failure stops the run', async () => {
  let reads = 0;
  const blocked = after => async () => {
    if (++reads > after) throw Object.assign(new Error(), { code: 'LOGIN_BLOCKED' });
    return day();
  };
  await assert.rejects(snapshot(blocked(0), range), { code: 'LOGIN_BLOCKED' });
  reads = 0;
  const result = await snapshot(blocked(1), range);
  assert.equal(reads, 2);
  assert.equal(result.not_reached.length, 5);
});
