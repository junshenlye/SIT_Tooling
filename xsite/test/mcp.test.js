// The real server over stdio, with a made-up snapshot and no saved session, so nothing reaches SIT.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

let directory;
let client;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'sit-mcp-'));
  for (const [id, name] of [[1, 'Networks'], [2, 'Network Security']]) {
    const folder = join(directory, `${name.replace(' ', '-')}_${id}`);
    await mkdir(join(folder, 'files'), { recursive: true });
    await writeFile(join(folder, 'data.json'), JSON.stringify({ taken: 0, id, name, code: '', start: null,
      end: null, sections: {} }));
  }
  await writeFile(join(directory, 'Networks_1', 'files', 'Week 1.txt'), 'subnet masks');
  await writeFile(join(directory, 'Networks_1', 'files', '.saved.json'), '{}');
  client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../mcp/server.js', import.meta.url))],
    env: { ...process.env, XSITE_SNAPSHOT_DIR: directory, XSITE_DATA_DIR: join(directory, 'none'),
      XSITE_ENV_FILE: join(directory, 'none.env') },
  }));
});
after(async () => {
  await client?.close();
  await rm(directory, { recursive: true, force: true });
});

const call = async (name, args = {}) => {
  const result = await client.callTool({ name, arguments: args });
  return { text: result.content[0].text, isError: Boolean(result.isError) };
};

test('offers finding and reading, and no way to sign in or write', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(),
    ['xsite_deadlines', 'xsite_list', 'xsite_open', 'xsite_search', 'xsite_status', 'xsite_sync']);
});

test('searches, then opens what it found', async () => {
  const { text } = await call('xsite_search', { query: 'subnet' });
  assert.match(text, /\[1\/file\/Week%201\.txt#1\]/);
  assert.match((await call('xsite_open', { ref: '1/file/Week%201.txt' })).text, /subnet masks/);
  assert.doesNotMatch((await call('xsite_list', { types: ['file'] })).text, /saved\.json/);
});

test('without a session it says so and opens no browser', async () => {
  assert.match((await call('xsite_status')).text, /"state":"none"/);
  assert.match((await call('xsite_sync')).text, /LOGIN_REQUIRED/);
});
