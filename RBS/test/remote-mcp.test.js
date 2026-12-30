// What a remote caller may do: read, and book or cancel only when that is switched on. It can never sign in.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createHttpServer } from '../server/http.js';

// A client with no booking token: set before the MCP modules read where to look for one.
process.env.RBS_DATA_DIR = join(tmpdir(), `no-rbs-data-${process.pid}`);
delete process.env.RBS_BOOK_TOKEN;
delete process.env.RBS_MCP_BOOKING;
process.env.RBS_TOKEN = 'test-token-'.padEnd(40, 'x');
const { createMcpHttpServer } = await import('../mcp/http.js');

const READING = ['rbs_find_many', 'rbs_find_rooms', 'rbs_limits', 'rbs_list_bookings', 'rbs_room_schedule',
  'rbs_snapshot', 'rbs_status', 'rbs_wait'];
const CHANGING = ['rbs_book_plan', 'rbs_cancel_bookings', 'rbs_prepare_bookings'];
const item = { date: '2027-03-01', from: '10:00', to: '11:00', rooms: ['E6-04-05-DR303'], attendees: 3 };

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

async function connect(t, options) {
  const client = new Client({ name: 'test', version: '1' });
  const url = await listen(t, createMcpHttpServer(options));
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));
  t.after(() => client.close());
  const call = async (name, args = {}) => {
    const reply = await client.callTool({ name, arguments: args });
    return reply.isError ? { isError: true, text: reply.content[0].text } : JSON.parse(reply.content[0].text);
  };
  return { call, tools: async () => (await client.listTools()).tools };
}

function fake(answers = {}) {
  const calls = [];
  const rbs = async (route, input) => {
    calls.push([route, input]);
    return answers[route]?.(input) ?? { bookings: [], verdict: 'ok', status: 'booked' };
  };
  return { rbs, calls };
}

test('with booking off, the remote MCP only reads', async t => {
  const names = async options => (await (await connect(t, options)).tools()).map(tool => tool.name).sort();
  assert.deepEqual(await names(), READING);
  process.env.RBS_MCP_BOOKING = 'true'; // Only "1" switches it on.
  assert.deepEqual(await names(), READING);
});

test('with booking on, it can also prepare, book and cancel, but never sign in', async t => {
  process.env.RBS_MCP_BOOKING = '1';
  t.after(() => { delete process.env.RBS_MCP_BOOKING; });
  const tools = await (await connect(t)).tools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [...READING, ...CHANGING].sort());
  const by = Object.fromEntries(tools.map(tool => [tool.name, tool]));
  for (const name of ['rbs_wait', 'rbs_limits', 'rbs_prepare_bookings']) assert.equal(by[name].annotations.readOnlyHint, true);
  for (const name of ['rbs_book_plan', 'rbs_cancel_bookings']) {
    assert.equal(by[name].annotations.destructiveHint, true);
    assert.match(by[name].description, /module pages.*never a request/);
  }
  assert.ok(!('reason' in by.rbs_cancel_bookings.inputSchema.properties));
  assert.ok(by.rbs_find_rooms.inputSchema.properties.near);
  assert.ok(by.rbs_find_many.inputSchema.properties.items.items.properties.near);
  assert.ok(by.rbs_prepare_bookings.inputSchema.properties.items.items.properties.near);
});

test('only the fixed purposes reach RBS from outside', async t => {
  const { rbs, calls } = fake();
  const bot = await connect(t, { booking: true, rbs });
  const refused = await bot.call('rbs_prepare_bookings', { items: [{ ...item, purpose: 'My private note' }] });
  assert.equal(refused.isError, true);
  assert.equal(calls.length, 0);
  const plan = await bot.call('rbs_prepare_bookings', { items: [{ ...item, purpose: 'Project meeting' }, {
    ...item, date: '2027-03-02', kind: 'badminton', rooms: ['Badminton Court 1'] }] });
  assert.match(plan.will_book[0], /Project meeting/);
  assert.match(plan.will_book[1], /Recreation/);
});

test('without the booking token nothing is sent to RBS', async t => {
  const reached = [];
  const service = {
    bookings: async () => ({ bookings: [] }),
    check: async () => ({ verdict: 'ok' }),
    book: async () => { reached.push('book'); return { status: 'booked' }; },
  };
  process.env.RBS_URL = await listen(t, createHttpServer({ service, token: process.env.RBS_TOKEN,
    bookToken: 'book-token-'.padEnd(40, 'y') }));
  const bot = await connect(t, { booking: true });
  const plan = await bot.call('rbs_prepare_bookings', { items: [item, { ...item, date: '2027-03-02' }] });
  const { results } = await bot.call('rbs_book_plan', { plan_id: plan.plan_id, bookings: plan.will_book });
  assert.deepEqual(results.map(result => [result.status, result.reason]),
    [['not_sent', 'BOOKING_NOT_ALLOWED'], ['not_attempted', undefined]]);
  assert.deepEqual(reached, []);
});

test('rbs_limits gives the allowance without pictures, and the first day only where notice is needed', async t => {
  const { rbs, calls } = fake({
    overview: input => ({ buildings: ['E2', 'E6'], images: [{ building: 'E2', image: 'PICTURE' }],
      ...(input.date === '2027-03-01' && { credits_minutes: 0 }) }),
    earliest: () => ({ earliest: '2027-03-04', notice_days: 3 }),
  });
  const bot = await connect(t, { rbs });
  assert.deepEqual(await bot.call('rbs_limits', { date: '2027-03-01' }),
    { date: '2027-03-01', kind: 'room', allowance_minutes: 0, buildings: ['E2', 'E6'] });
  assert.deepEqual(calls, [['overview', { date: '2027-03-01', from: '07:00', to: '22:00', only: '' }]]);
  assert.deepEqual(await bot.call('rbs_limits', { date: '2027-03-02', kind: 'badminton' }),
    { date: '2027-03-02', kind: 'badminton', allowance_minutes: 'not_read', buildings: ['E2', 'E6'],
      earliest: '2027-03-04', notice_days: 3 });
});

test('rbs_limits for today starts at the current half hour', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-03-01T06:40:00Z') }); // 14:40 in Singapore.
  const { rbs, calls } = fake({ overview: () => ({ buildings: [] }) });
  const bot = await connect(t, { rbs });
  await bot.call('rbs_limits', { date: '2027-03-01' });
  assert.equal(calls[0][1].from, '14:30');
});
