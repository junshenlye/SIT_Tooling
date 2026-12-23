// The skill is only text, so nothing else notices when a tool it names is renamed or the app would refuse it.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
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
