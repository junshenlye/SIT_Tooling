// A browser that hangs must not hold up everything after it. All fakes.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { ORIGIN } from '../core/config.js';
import { check, snapshot, stop } from '../core/session.js';
import { createService } from '../server/service.js';

let root;
before(async () => { root = await mkdtemp(join(tmpdir(), 'sit-limit-')); });
after(() => rm(root, { recursive: true, force: true }));
const limits = { quickMs: 20, longMs: 20, graceMs: 30 };

test('a hung job is stopped once, not repeated, and the next one runs', async () => {
  let end;
  const seen = [];
  const xsite = { check: () => { seen.push('check'); return new Promise((_, reject) => { end = reject; }); },
    stop: async () => { seen.push('stop'); end(new Error('browser closed')); },
    download: async () => { seen.push('download'); return []; } };
  const service = createService({ xsite, root, ...limits, onWedged: () => seen.push('restart') });
  await assert.rejects(service.status(), { code: 'TIMEOUT' });
  assert.deepEqual(await service.download({ module: 'x' }), []);
  assert.deepEqual(seen, ['check', 'stop', 'download']);
});

test('a job that ignores the browser closing asks for a restart', async () => {
  let restarts = 0;
  const service = createService({ xsite: { check: () => new Promise(() => {}), stop: async () => {} }, root, ...limits,
    onWedged: () => { restarts += 1; } });
  await assert.rejects(service.status(), { code: 'TIMEOUT' });
  assert.equal(restarts, 1);
});

test('a hung refresh ends as failed, and its later steps never start', async () => {
  let end;
  let later = 0;
  const service = createService({ root, ...limits, xsite: { stop: async () => end(new Error('browser closed')),
    snapshot: () => new Promise((_, reject) => { end = reject; }), allForums: async () => { later += 1; } } });
  const { state, error } = await service.refresh();
  assert.deepEqual([state, error, later], ['failed', 'TIMEOUT', 0]);
});

// A signed-in page whose requests never come back until its browser is closed.
async function hanging(name) {
  const sessionFile = join(root, name);
  await writeFile(sessionFile, JSON.stringify({ signedInAt: 1, cookies: [{ name: 'a', domain: 'x' }] }));
  let closed = false;
  let asked;
  const waiting = new Promise(resolve => { asked = resolve; });
  let fail;
  const page = { goto: async () => ({ status: () => 200 }), url: () => `${ORIGIN}/d2l/home`, isClosed: () => closed,
    evaluate: () => closed ? Promise.reject(new Error('closed')) :
      new Promise((_, reject) => { fail = reject; asked(); }) };
  const launch = async () => ({ addCookies: async () => {}, cookies: async () => [], newPage: async () => page,
    close: async () => { closed = true; fail?.(new Error('closed')); } });
  return { waiting, options: { sessionFile, launch } };
}

test('stopping closes the browser, and what was read by then is not taken for an answer', async () => {
  for (const [name, job] of [['check', check], ['snapshot', options => snapshot({ ...options, snapshotDir: join(root, 'none') })]]) {
    const { waiting, options } = await hanging(`${name}.json`);
    const result = assert.rejects(job(options), { code: 'TIMEOUT' }, name);
    await waiting;
    await stop();
    await result;
  }
});
