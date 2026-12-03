import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sessionBundleStore } from '../src/session-bundle.mjs';
import { bookingPath, portal } from '../src/config.mjs';

test('a second Node process reads only the scoped cookies from the encrypted local bundle', async t => {
  const root = await mkdtemp(join(tmpdir(), 'sit-bundle-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = { directory: join(root, 'data'), keyDirectory: join(root, 'key') };
  let time = Date.now();
  const store = sessionBundleStore({ ...paths, now: () => time });
  const sample = { domain: portal.hostname, name: '.AspNet.Cookies', value: 'test-fixture-only', path: '/', expires: -1 };
  const context = { cookies: async urls => {
    assert.deepEqual(urls, [new URL(bookingPath, portal).href]);
    return [sample, { ...sample, domain: '.singaporetech.edu.sg' }, { ...sample, name: 'unrelated' }];
  } };
  assert.equal(await store.load(), null);
  const deadline = await store.save(context);
  const file = join(paths.directory, 'rbs.enc');
  const bytes = await readFile(file);
  assert.equal(bytes.includes(Buffer.from(sample.value)), false);
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  const child = `import {sessionBundleStore} from './src/session-bundle.mjs';
    const bundle = await sessionBundleStore(JSON.parse(process.argv[1])).load();
    console.log(bundle.cookies.length === 1 && bundle.cookies[0].value === 'test-fixture-only');`;
  assert.equal(execFileSync(process.execPath, ['--input-type=module', '-e', child, JSON.stringify(paths)], {encoding:'utf8'}).trim(), 'true');
  time = deadline;
  assert.equal(await store.load(), null);
  time--;
  bytes[bytes.length - 1] ^= 1;
  await writeFile(file, bytes);
  assert.equal(await store.load(), null);
});
