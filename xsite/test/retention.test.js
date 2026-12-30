// Clearing downloaded files that have not been read for a while, and fetching them again. All fakes.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { saveFiles } from '../core/download.js';
import { listFiles } from '../core/files.js';
import { evict, keepDays } from '../core/retention.js';
import { createService } from '../server/service.js';

const DAY = 86_400_000;
const item = { id: 7, title: 'Week 1', type: 'txt', modified: 'a' };
const answer = text => async () => ({ status: 200, bytes: Buffer.from(text) });
let root, folder, files;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sit-retention-'));
  folder = join(root, 'Networks_42');
  files = join(folder, 'files');
  await mkdir(folder);
  await saveFiles(files, [item], answer('one'));
});
afterEach(() => rm(root, { recursive: true, force: true }));
const age = (name, days) => {
  const then = new Date(Date.now() - days * DAY);
  return utimes(join(files, name), then, then);
};

test('off unless a positive number of days is given', () => {
  assert.deepEqual([undefined, '', '0', 'x', '3'].map(value => keepDays(value ?? '')), [null, null, null, null, 3]);
});

test('clears only old files that the tool saved, and keeps them listed', async () => {
  await writeFile(join(files, 'mine.txt'), 'notes');
  await age('mine.txt', 30);
  assert.equal(await evict(folder, 3), 0);
  await age('Week 1.txt', 4);
  assert.equal(await evict(folder, 3), 1);
  assert.deepEqual((await readdir(files)).filter(name => !name.startsWith('.')), ['mine.txt']);
  assert.deepEqual(await listFiles(folder), ['Week 1.txt', 'mine.txt']);
});

test('an ordinary download does not bring cleared files back, but a changed one comes', async () => {
  await age('Week 1.txt', 4);
  await evict(folder, 3);
  assert.equal((await saveFiles(files, [item], answer('one'))).added, 0);
  assert.equal((await saveFiles(files, [{ ...item, modified: 'b' }], answer('two'))).added, 1);
});

test('the older copy of an updated file is cleared too', async () => {
  await writeFile(join(files, '.saved.json'),
    JSON.stringify({ 7: { name: 'Week 1 (2).txt', modified: 'b', old: ['Week 1.txt'] } }));
  await writeFile(join(files, 'Week 1 (2).txt'), 'two');
  await age('Week 1.txt', 4);
  assert.equal(await evict(folder, 3), 1);
  assert.deepEqual(await listFiles(folder), ['Week 1 (2).txt']);
});

test('reading a cleared file fetches that one file again', async () => {
  await age('Week 1.txt', 4);
  await evict(folder, 3);
  const calls = [];
  const xsite = { download: async options => {
    calls.push([options.moduleId, options.ids]);
    await saveFiles(files, [item], answer('one again'), () => {}, options.ids);
  } };
  const service = createService({ xsite, root });
  assert.match(await service.read({ module: 'networks', file: 'week 1' }), /one again/);
  assert.match(await service.read({ module: 'networks', file: 'week 1' }), /one again/);
  assert.deepEqual(calls, [['42', ['7']]]);
});

test('says so when xSiTe will not give a cleared file again', async () => {
  await age('Week 1.txt', 4);
  await evict(folder, 3);
  const service = createService({ xsite: { download: async () => [] }, root });
  await assert.rejects(service.read({ module: 'networks', file: 'week 1' }), { code: 'NO_SUCH_FILE' });
});

test('reading a file starts its days again', async () => {
  await age('Week 1.txt', 2.9);
  await createService({ xsite: {}, root }).read({ module: 'networks', file: 'week 1' });
  assert.equal(await evict(folder, 3, Date.now() + DAY), 0);
});

test('a refresh clears files of open modules only', async () => {
  await age('Week 1.txt', 4);
  let end = '2000-01-01';
  const xsite = { snapshot: async () => {}, allForums: async () => ({ failed: [] }), download: async () => [],
    modules: async () => [{ id: 42, name: 'Networks', open: true, end }] };
  const service = createService({ xsite, root, days: 3 });
  assert.equal((await service.refresh()).state, 'done');
  assert.deepEqual((await readdir(files)).sort(), ['.saved.json', 'Week 1.txt']);
  end = null;
  assert.equal((await service.refresh()).state, 'done');
  assert.deepEqual(await readdir(files), ['.saved.json']);
});

test('a cleared file is refused at once during a refresh, and nothing is fetched', async () => {
  await age('Week 1.txt', 4);
  await evict(folder, 3);
  let finish;
  let fetched = 0;
  const service = createService({ root, patience: 5, xsite: { check: async () => ({ state: 'active' }), download: async () => { fetched++; return []; },
    snapshot: () => new Promise((_, reject) => { finish = () => reject(new Error('over')); }) } });
  assert.deepEqual(await service.refresh(), { state: 'running' });
  for (const route of ['file', 'read', 'pin']) {
    await assert.rejects(Promise.race([service[route]({ module: 'networks', file: 'week 1' }),
      new Promise((_, reject) => setTimeout(reject, 1000, new Error(`${route} waited`)))]), { code: 'BUSY' }, route);
  }
  assert.equal(fetched, 0);
  finish();
  while ((await service.status()).state === 'busy') await delay(5); // It writes how it ended into the folder.
});
