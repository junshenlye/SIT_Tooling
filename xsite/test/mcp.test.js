// The real server over stdio, with a made-up snapshot and no saved session, so nothing reaches SIT.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
  for (const name of ['Networks_1', 'Network-Security_2']) {
    await mkdir(join(directory, name, 'files'), { recursive: true });
    await writeFile(join(directory, name, 'summary.md'), `# ${name}\n`);
    await writeFile(join(directory, name, 'data.json'), JSON.stringify({ name, taken: '2026-12-01T00:00:00Z',
      sections: Object.fromEntries(['grades', 'assignments', 'quizzes', 'due', 'announcements', 'content']
        .map(section => [section, { state: 'ok', items: [] }])) }));
  }
  await writeFile(join(directory, 'Networks_1', 'files', 'Week 1.pdf'), 'x');
  await writeFile(join(directory, 'Networks_1', 'files', '.saved.json'), '{}');
  await writeFile(join(directory, 'overview.md'), '# Snapshot\n');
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

test('offers no way to sign in or post', async () => {
  const { tools } = await client.listTools();
  const names = tools.map(tool => tool.name).sort();
  assert.deepEqual(names, ['xsite_download', 'xsite_exam_hints', 'xsite_forum_activity',
    'xsite_forums', 'xsite_health', 'xsite_module', 'xsite_overview', 'xsite_pin_file', 'xsite_read_file', 'xsite_refresh', 'xsite_search', 'xsite_status',
    'xsite_task_save', 'xsite_tasks', 'xsite_thread']);
  assert.ok(!names.some(name => /login|sign|code|post|send|tick|done|delete|remove|hide/.test(name)));
  const { inputSchema } = tools.find(tool => tool.name === 'xsite_task_save');
  assert.deepEqual(Object.keys(inputSchema.properties).sort(), ['due', 'id', 'link', 'module', 'needs', 'quote', 'separate', 'source', 'time', 'title']);
});

test('reads the snapshot and lists downloaded files', async () => {
  assert.equal((await call('xsite_overview')).text, '# Snapshot\n');
  const { text } = await call('xsite_module', { module: 'networks' });
  assert.match(text, /# Networks_1[\s\S]*Week 1\.pdf/);
  assert.doesNotMatch(text, /saved\.json/);
});

test('saves a task only with a real quote', async () => {
  const input = { module: 'networks', title: 'Lab test', due: '2030-10-07', source: 'Lab test', quote: 'The lab test is on 7 Oct 2030.' };
  assert.match((await call('xsite_task_save', input)).text, /NO_SUCH_SOURCE/);
  const path = join(directory, 'Networks_1', 'data.json');
  const data = JSON.parse(await readFile(path, 'utf8'));
  data.sections.announcements.items = [{ id: 1, title: 'Lab test', body: input.quote, posted: '2026-12-01T00:00:00Z' }];
  await writeFile(path, JSON.stringify(data));
  assert.match((await call('xsite_task_save', input)).text, /"state":"saved","id":"t1"/);
  assert.match((await call('xsite_tasks', { module: 'networks' })).text, /Lab test \(Networks_1, saved as t1/);
});

test('asks which module when several match', async () => {
  const { text, isError } = await call('xsite_module', { module: 'network' });
  assert.equal(isError, true);
  assert.match(text, /SEVERAL_MODULES[\s\S]*Network-Security_2/);
});

test('without a session it says so and opens no browser', async () => {
  assert.match((await call('xsite_status')).text, /"state":"none"/);
  for (const [name, args] of [['xsite_refresh'], ['xsite_download', { module: 'networks' }],
    ['xsite_forums', { module: 'networks' }]]) {
    assert.match((await call(name, args)).text, /LOGIN_REQUIRED/);
  }
});
