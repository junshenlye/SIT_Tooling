// The skill is only text, so nothing else notices when a tool it names is renamed or the app would refuse it.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { search } from '../core/search.js';
import { createMcpServer } from '../mcp/tools.js';

const SKILLS = new URL('../skills/', import.meta.url);
// Named in a skill before it exists; the skill must then say "if available".
const COMING = ['xsite_task_save'];

async function toolNames() {
  const [near, far] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer({});
  const client = new Client({ name: 'test', version: '1' });
  await Promise.all([server.connect(far), client.connect(near)]);
  const { tools } = await client.listTools();
  await client.close();
  return tools.map(tool => tool.name);
}

for (const folder of (await readdir(SKILLS, { withFileTypes: true })).filter(entry => entry.isDirectory())) {
  const text = await readFile(new URL(`${folder.name}/SKILL.md`, SKILLS), 'utf8');

  test(`skill ${folder.name}: the frontmatter is what Claude accepts`, () => {
    const [, head] = text.match(/^---\n([\s\S]*?)\n---\n/) ?? [];
    assert.ok(head, 'the file starts with frontmatter');
    const fields = Object.fromEntries(head.split('\n').map(row => {
      const [, key, value] = row.match(/^([a-z-]+): (\S.*)$/) ?? [];
      assert.ok(key, `one "key: value" on each line: ${row}`);
      return [key, value];
    }));
    assert.deepEqual(Object.keys(fields).sort(), ['description', 'name']);
    assert.equal(fields.name, folder.name);
    assert.match(fields.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(fields.name.length <= 64);
    assert.doesNotMatch(fields.name, /claude|anthropic/);
    assert.ok(fields.description.length <= 1024, `${fields.description.length} characters`);
    // Unquoted YAML breaks on ": " and " #", and on some first characters. The app refuses tags.
    assert.doesNotMatch(fields.description, /[<>]|: | #|^[^A-Za-z]/);
    assert.ok(text.trimEnd().split('\n').length <= 120);
  });

  test(`skill ${folder.name}: every tool it names exists`, async () => {
    const real = await toolNames();
    // A bare "xsite_" is the prefix of them all.
    const named = [...new Set(text.match(/\bxsite_[a-z_]*[a-z]/g))];
    assert.ok(named.length);
    for (const name of named.filter(name => !real.includes(name))) {
      assert.ok(COMING.includes(name), `${name} is not a tool`);
      for (const at of text.matchAll(new RegExp(name, 'g'))) {
        assert.match(text.slice(Math.max(0, at.index - 60), at.index), /if available/, `${name} may be missing`);
      }
    }
  });
}

// With only "deadline extended", a quiz moved to an earlier day was missed, and the plan gave the old day.
test('skill study: its search for changed dates finds a moved quiz and an extended deadline', async () => {
  const text = await readFile(new URL('study/SKILL.md', SKILLS), 'utf8');
  const [, query] = text.replace(/\s+/g, ' ').match(/`xsite_search` once, without a module, for "([^"]+)"/) ?? [];
  assert.ok(query, 'the skill gives the words to search for');
  const root = await mkdtemp(join(tmpdir(), 'sit-skill-'));
  try {
    const folder = join(root, 'INF0000-Example_1');
    await mkdir(join(folder, 'files'), { recursive: true });
    await writeFile(join(folder, 'data.json'), JSON.stringify({ sections: { announcements: { items: [
      { title: 'Room change', posted: '2026-03-02', body: 'Quiz 1 is moved to Thursday.' },
      { title: 'More time', posted: '2026-03-01', body: 'The deadline of Assignment 1 is extended to Friday.' },
    ] } } }));
    // Lecture text uses the same words for other things.
    for (let i = 1; i <= 8; i += 1) {
      await writeFile(join(folder, 'files', `Notes ${i}.txt`), 'The value is moved to memory. An extended example follows.');
    }
    const found = await search({ query }, root);
    assert.match(found, /Room change/);
    assert.match(found, /More time/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
