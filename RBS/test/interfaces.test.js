import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createHttpServer } from '../server/http.js';
import { createService } from '../server/service.js';

const path = relative => fileURLToPath(new URL(relative, import.meta.url));
const token = 'test-token-'.padEnd(40, 'x');
let server;
let env;

before(async () => {
  const session = { run: async () => { throw new Error('RBS must not be reached'); } };
  server = createHttpServer({ service: createService({ session }), token });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  env = { ...process.env, RBS_URL: `http://127.0.0.1:${server.address().port}`, RBS_TOKEN: token };
});
after(() => server.close());

const cli = (...args) => new Promise(resolve => {
  const child = spawn(process.execPath, [path('../cli/rbs.js'), ...args], { env });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', data => { stdout += data; });
  child.stderr.on('data', data => { stderr += data; });
  child.on('close', status => resolve({ status, stdout, stderr }));
});

test('CLI explains usage and relays the server rejecting bad input', async () => {
  assert.match((await cli('--help')).stdout, /rbs find/);
  assert.equal((await cli('book')).status, 2);
  const past = await cli('find', '2020-01-01', '14:00', '15:00');
  assert.equal(past.status, 1);
  assert.match(past.stderr, /^INVALID_DATE:/);
});

test('MCP server lists its tools and returns structured failures', async t => {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path('../mcp/server.js')], env }));
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['rbs_book_plan', 'rbs_cancel_bookings', 'rbs_find_many',
    'rbs_find_rooms', 'rbs_limits', 'rbs_list_bookings', 'rbs_login', 'rbs_prepare_bookings', 'rbs_room_schedule', 'rbs_snapshot',
    'rbs_status', 'rbs_wait']);
  // On the same computer the purpose and the reason stay free text.
  const inputs = name => tools.find(tool => tool.name === name).inputSchema.properties;
  assert.ok(!inputs('rbs_prepare_bookings').items.items.properties.purpose.enum);
  assert.ok(inputs('rbs_cancel_bookings').reason);
  assert.deepEqual(tools.filter(tool => tool.annotations.destructiveHint).map(tool => tool.name).sort(),
    ['rbs_book_plan', 'rbs_cancel_bookings']);
  const stale = await client.callTool({ name: 'rbs_book_plan', arguments: { plan_id: 'none', bookings: ['x'] } });
  assert.equal(JSON.parse(stale.content[0].text).status, 'PLAN_EXPIRED');
  const reply = await client.callTool({ name: 'rbs_find_rooms',
    arguments: { date: '2020-01-01', from: '14:00', to: '15:00' } });
  assert.equal(reply.isError, true);
  assert.equal(JSON.parse(reply.content[0].text).status, 'INVALID_DATE');
});

test('every npm command named in the README exists', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const { scripts } = JSON.parse(read('../package.json'));
  for (const [, name] of read('../README.md').matchAll(/npm (?:run )?(start|test|(?<=run )[\w-]+)/g)) {
    assert.ok(scripts[name], `package.json has no "${name}" script`);
  }
});
