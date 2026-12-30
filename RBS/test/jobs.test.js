// Booking over separate HTTP requests: jobs outlive the call that started them. RBS is a fake.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createMcpHttpServer } from '../mcp/http.js';

const held = { bookingId: 'BKG00000001', room: 'E2-03-08-DR210', date: '11 Mar 2027', time: '15:00-16:00' };
const cancelHeld = { booking_id: held.bookingId, room: held.room, date: held.date, time: held.time };
const item = date => ({ date, from: '10:00', to: '11:00', rooms: ['E6-04-05-DR303'], attendees: 3 });
const items = [item('2027-03-01'), item('2027-03-02'), item('2027-03-03')];

// `gate` holds back every booking until `open` is called.
async function setup(t, { gated = false, waitMs = 40, book } = {}) {
  const calls = [];
  let open;
  const gate = new Promise(resolve => { open = resolve; });
  if (!gated) open();
  const rbs = async (route, input) => {
    calls.push([route, input]);
    if (route === 'bookings') return { bookings: input.filter === 'upcoming' ? [held] : [] };
    if (route === 'check') return { verdict: 'ok' };
    if (route === 'plan') { await gate; return { results: [], booked: false }; }
    if (route === 'book') { await gate; return book?.(input) ?? { status: 'booked' }; }
    return { status: 'cancelled' };
  };
  const clock = { now: 0 };
  const server = createMcpHttpServer({ booking: true, rbs, waitMs, now: () => clock.now });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { open(); server.closeAllConnections(); server.close(); });
  const url = new URL(`http://127.0.0.1:${server.address().port}/mcp`);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(url));
  t.after(() => client.close());
  const call = async (name, args = {}) =>
    JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  const prepare = async (wanted = items) => {
    const plan = await call('rbs_prepare_bookings', { items: wanted });
    return { plan_id: plan.plan_id, bookings: plan.will_book };
  };
  const sent = route => calls.filter(([name]) => name === route).map(([, input]) => input);
  return { call, prepare, sent, open, clock, url };
}
const finish = async (bot, job) => {
  let result;
  do result = await bot.call('rbs_wait', { job_id: job }); while (result.status === 'running');
  return result;
};
const statuses = result => result.results.map(entry => entry.status);
const booked = ['booked', 'booked', 'booked'];

test('prepare and book work in separate requests', async t => {
  const bot = await setup(t);
  const plan = await bot.prepare();
  assert.deepEqual(statuses(await bot.call('rbs_book_plan', plan)), booked);
});

test('a long job says where it is, and rbs_wait returns its result', async t => {
  const bot = await setup(t, { gated: true });
  const running = await bot.call('rbs_book_plan', await bot.prepare());
  assert.deepEqual([running.status, running.done, running.total], ['running', 0, 3]);
  assert.equal((await bot.call('rbs_wait', { job_id: running.job_id })).status, 'running');
  bot.open();
  assert.deepEqual(statuses(await finish(bot, running.job_id)), booked);
  bot.clock.now += 61 * 60_000;
  const gone = await bot.call('rbs_wait', { job_id: running.job_id });
  assert.equal(gone.status, 'JOB_UNKNOWN');
  assert.match(gone.message, /rbs_list_bookings/);
});

test('many searches run as a job too', async t => {
  const bot = await setup(t, { gated: true });
  const running = await bot.call('rbs_find_many', { items: [{ date: '2027-03-01', from: '10:00', to: '11:00', near: 'E2' }] });
  assert.equal(running.status, 'running');
  bot.open();
  assert.deepEqual(await finish(bot, running.job_id), { results: [], booked: false });
  assert.equal(bot.sent('plan')[0].items[0].near, 'E2');
});

test('dropping the connection does not stop the booking or send it twice', async t => {
  const bot = await setup(t, { gated: true, waitMs: 5_000 });
  const plan = await bot.prepare();
  const connection = new AbortController();
  const dropped = fetch(bot.url, { method: 'POST', signal: connection.signal,
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'rbs_book_plan', arguments: plan } }),
  }).then(response => response.text()).catch(error => error.name);
  while (!bot.sent('book').length) await sleep(5);
  connection.abort();
  assert.equal(await dropped, 'AbortError');
  bot.open();
  assert.deepEqual(statuses(await bot.call('rbs_book_plan', plan)), booked);
  assert.equal(bot.sent('book').length, 3);
});

test('the same booking call, repeated or at once, sends each booking once', async t => {
  const bot = await setup(t, { gated: true });
  const plan = await bot.prepare();
  const [one, two] = await Promise.all([bot.call('rbs_book_plan', plan), bot.call('rbs_book_plan', plan)]);
  assert.equal(one.job_id, two.job_id);
  bot.open();
  assert.deepEqual(statuses(await finish(bot, one.job_id)), booked);
  assert.deepEqual(statuses(await bot.call('rbs_book_plan', plan)), booked);
  assert.deepEqual(bot.sent('book').map(body => body.date), ['2027-03-01', '2027-03-02', '2027-03-03']);
});

test('a refused book call is not remembered', async t => {
  const bot = await setup(t);
  const plan = await bot.prepare();
  assert.equal((await bot.call('rbs_book_plan', { ...plan, bookings: ['wrong'] })).status, 'PLAN_MISMATCH');
  assert.deepEqual(statuses(await bot.call('rbs_book_plan', plan)), booked);
});

test('one change at a time', async t => {
  const bot = await setup(t, { gated: true });
  const first = await bot.prepare();
  const second = await bot.prepare([item('2027-03-08')]);
  const running = await bot.call('rbs_book_plan', first);
  const refused = await bot.call('rbs_book_plan', second);
  assert.deepEqual([refused.status, refused.job_id], ['PLAN_RUNNING', running.job_id]);
  bot.open();
  await finish(bot, running.job_id);
  assert.deepEqual(statuses(await bot.call('rbs_book_plan', second)), ['booked']);
});

test('cancelling first stops a running booking: the one being sent finishes', async t => {
  const bot = await setup(t, { gated: true });
  const running = await bot.call('rbs_book_plan', await bot.prepare());
  const cancel = await bot.call('rbs_cancel_bookings', { bookings: [cancelHeld] });
  assert.equal(cancel.status, 'running');
  assert.equal((await bot.call('rbs_cancel_bookings', { bookings: [cancelHeld] })).job_id, cancel.job_id);
  assert.equal(bot.sent('cancel').length, 0);
  bot.open();
  const result = await finish(bot, cancel.job_id);
  assert.deepEqual(statuses(result), ['cancelled']);
  assert.equal(result.stopped.job_id, running.job_id);
  assert.deepEqual(statuses(result.stopped), ['booked', 'not_attempted', 'not_attempted']);
  assert.equal(bot.sent('book').length, 1);
  assert.deepEqual(bot.sent('cancel'), [{ bookingId: held.bookingId, reason: 'Plans changed' }]);
});

test('an empty cancel list only stops', async t => {
  const bot = await setup(t, { gated: true });
  await bot.call('rbs_book_plan', await bot.prepare());
  const stop = await bot.call('rbs_cancel_bookings', { bookings: [] });
  bot.open();
  const result = await finish(bot, stop.job_id);
  assert.deepEqual(result.results, []);
  assert.deepEqual(statuses(result.stopped), ['booked', 'not_attempted', 'not_attempted']);
  assert.equal(bot.sent('cancel').length, 0);
  assert.deepEqual(await bot.call('rbs_cancel_bookings', { bookings: [] }), { results: [] });
});

test('an unconfirmed item cannot be prepared again', async t => {
  const bot = await setup(t, { book: () => ({ status: 'unconfirmed' }) });
  await bot.call('rbs_book_plan', await bot.prepare([items[0]]));
  const again = await bot.call('rbs_prepare_bookings', { items: [items[0]] });
  assert.equal(again.items[0].status, 'unconfirmed_earlier');
  assert.equal(again.plan_id, undefined);
  assert.equal(bot.sent('book').length, 1);
});
