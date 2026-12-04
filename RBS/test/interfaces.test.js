import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const path = relative => fileURLToPath(new URL(relative, import.meta.url));
const cli = (...args) => spawnSync(process.execPath, [path('../cli/rbs.js'), ...args], { encoding: 'utf8' });

test('CLI explains usage and rejects bad input before starting a browser', () => {
  assert.match(cli('--help').stdout, /rbs find/);
  assert.equal(cli('book').status, 2);
  const past = cli('find', '2020-01-01', '14:00', '15:00');
  assert.equal(past.status, 1);
  assert.match(past.stderr, /^INVALID_DATE:/);
});

test('MCP server lists its tools and returns structured failures', async t => {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path('../mcp/server.js')] }));
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(),
    ['rbs_find_rooms', 'rbs_list_bookings', 'rbs_login', 'rbs_room_schedule', 'rbs_status']);
  const reply = await client.callTool({ name: 'rbs_find_rooms',
    arguments: { date: '2020-01-01', from: '14:00', to: '15:00' } });
  assert.equal(reply.isError, true);
  assert.equal(JSON.parse(reply.content[0].text).status, 'INVALID_DATE');
});
