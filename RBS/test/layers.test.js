// Which folder may import which. Only the server drives SIT; the other interfaces go through client/.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const ALLOWED = {
  shared: [],
  core: ['shared'],
  server: ['core', 'shared'],
  client: ['shared'],
  cli: ['client', 'shared'],
  telegram: ['client', 'shared'],
  mcp: ['client', 'shared'],
  scripts: ['client', 'shared'],
};
// `unlock` works on the sign-in files directly, so it has to run without a server.
const EXCEPTIONS = new Set(['cli/rbs.js -> core/login.js']);

test('no folder imports past its layer', () => {
  const wrong = [];
  for (const [folder, allowed] of Object.entries(ALLOWED)) {
    for (const name of readdirSync(new URL(`${folder}/`, root)).filter(name => name.endsWith('.js'))) {
      const file = new URL(`${folder}/${name}`, root);
      for (const [, spec] of readFileSync(file, 'utf8').matchAll(/(?:\bfrom|\bimport\s*\(?)\s*'(\.[^']+)'/g)) {
        const target = fileURLToPath(new URL(spec, file)).slice(fileURLToPath(root).length).replaceAll('\\', '/');
        const layer = target.split('/')[0];
        const edge = `${folder}/${name} -> ${target}`;
        if (layer !== folder && !allowed.includes(layer) && !EXCEPTIONS.has(edge)) wrong.push(edge);
      }
    }
  }
  assert.deepEqual(wrong, []);
});
