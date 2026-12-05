// End to end through HTTP and a real headless Chrome, against the fake SIT.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createClient } from '../client/index.js';
import { creditsLeft } from '../core/rules.js';
import { createSession } from '../core/session.js';
import { today } from '../core/time.js';
import { createHttpServer } from '../server/http.js';
import { createQueue } from '../server/queue.js';
import { createService } from '../server/service.js';
import { fakeSit } from './helpers/fake-sit.js';

const token = 'test-token-'.padEnd(40, 'x');
const date = today(new Date(Date.now() + 2 * 86_400_000));
const search = { date, from: '14:00', to: '15:00' };
const sit = fakeSit();
let directory;
let options;
let session;
let server;
let url;
let call;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'sit-server-'));
  options = { prepare: sit.prepare, sessionFile: join(directory, 'session.json'),
    blockFile: join(directory, 'block.json'),
    credentials: async () => ({ username: 'student@example.test', password: 'test-only-password' }) };
  session = createSession(options);
  server = createHttpServer({ service: createService({ session, cacheMs: 0 }), token });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
  call = createClient({ url, token });
});
after(async () => {
  server.close();
  await session.close();
  await rm(directory, { recursive: true, force: true });
});

test('signs in once, then finds rooms', async () => {
  const result = await call('find', search);
  assert.equal(result.status, 'complete');
  assert.equal(result.rooms.length, 2);
  assert.equal(sit.state.passwords, 1);
});

test('draws a day overview, and marks half hours it could not read', async () => {
  const result = await call('overview', { date });
  assert.equal(result.status, 'partial');
  assert.equal(result.rooms.length, 2);
  assert.deepEqual(result.images.map(entry => entry.building), ['E2']);
  assert.equal(result.credits_minutes, 240);
  assert.equal(Buffer.from(result.images[0].image, 'base64').subarray(1, 4).toString(), 'PNG');
});

test('asks RBS whether chosen half hours are allowed, sending what its own page sends', async () => {
  const input = { room: 'E2-01-01-DRa', date, slots: ['14:30', '14:00'] };
  const allowed = await call('check', input);
  assert.deepEqual([allowed.verdict, allowed.credits_minutes], ['ok', 240]);
  assert.deepEqual(JSON.parse(sit.state.checked.get('SlotList')).map(slot => [slot.SRNO, slot.SLT_Time, slot.SLT_Desc]),
    [[1, '14:00', '14:00-14:30'], [2, '14:30', '14:30-15:00']]);
  assert.equal(sit.state.checked.get('MaxBkgRuleVal'), '5');
  sit.state.rule = 'CheckQuota';
  assert.equal((await call('check', input)).reason, 'credits');
  sit.state.rule = 'SomethingNew';
  assert.equal((await call('check', input)).verdict, 'unknown');
  delete sit.state.rule;
  assert.equal((await call('check', { ...input, slots: ['16:00'] })).reason, 'taken');
  await assert.rejects(call('check', { ...input, slots: [] }), { code: 'INVALID_TIME' });
});

test('reads the allowance the way the RBS page shows it', () => {
  assert.deepEqual([240, 0, -30, -1, undefined, ''].map(Quota => creditsLeft([{ Quota }])),
    [240, 0, 0, undefined, undefined, undefined]);
});

test('reuses the saved cookies after the browser restarts, without the password', async () => {
  await session.close();
  assert.equal((await call('status')).status, 'signed_in');
  await call('find', search);
  assert.equal(sit.state.passwords, 1);
});

test('an expired session signs in again exactly once', async () => {
  sit.expireAll();
  assert.equal((await call('status')).status, 'signed_out');
  assert.equal(sit.state.passwords, 1);
  assert.equal((await call('find', search)).status, 'complete');
  assert.equal(sit.state.passwords, 2);
});

test('parallel requests reach RBS one at a time', async () => {
  sit.state.delay = 100;
  const hours = ['09', '10', '11', '12'];
  await Promise.all(hours.map(h => call('find', { date, from: `${h}:00`, to: `${h}:30` })));
  sit.state.delay = 0;
  assert.equal(sit.state.overlap, 1);
});

test('rejects a wrong token and bad input without touching RBS', async () => {
  const before = sit.state.searches;
  await assert.rejects(createClient({ url, token: 'y'.repeat(40) })('find', search), { code: 'UNAUTHORIZED' });
  await assert.rejects(call('find', { ...search, buildings: 'E2' }), { code: 'INVALID_BUILDING' });
  await assert.rejects(call('plan', { items: [search, { date: 'x' }] }), { code: 'INVALID_DATE' });
  assert.equal(sit.state.searches, before);
});

test('a plan searches each slot and books nothing', async () => {
  const result = await call('plan', { items: [search, { ...search, from: '14:30' }] });
  assert.equal(result.booked, false);
  assert.deepEqual(result.results.map(item => item.total_rooms), [2, 2]);
});

test('identical searches share one visit, and a short cache serves repeats', async () => {
  let runs = 0;
  const service = createService({ session: { run: async () => { runs++; return { status: 'complete', rooms: [] }; } } });
  await Promise.all([service.find(search), service.find(search)]);
  await service.find(search);
  assert.equal(runs, 1);
});

test('the queue refuses work past its limit', async () => {
  const queue = createQueue({ limit: 1 });
  let release;
  const first = queue.run(() => new Promise(resolve => { release = resolve; }));
  await assert.rejects(queue.run(async () => {}), { code: 'BUSY' });
  await new Promise(resolve => setImmediate(resolve));
  release();
  await first;
});

test('an overrunning job is stopped before the next one starts', async () => {
  let stop;
  const events = [];
  const stuck = { run: () => new Promise((_, reject) => { stop = reject; }),
    close: async () => { events.push('closed'); stop(new Error('browser closed')); } };
  const service = createService({ session: stuck, deadlineMs: 20 });
  await assert.rejects(service.login(), { code: 'TIMEOUT' });
  assert.deepEqual(events, ['closed']);
});

test('the client refuses to send the token over plain http to another machine', () => {
  assert.throws(() => createClient({ url: 'http://example.test:8787', token }), { code: 'INSECURE_URL' });
});

test('a job that ignores the browser closing triggers a restart instead of holding the lock', async () => {
  let restarts = 0;
  const wedged = { run: () => new Promise(() => {}), close: async () => {} };
  const service = createService({ session: wedged, deadlineMs: 20, graceMs: 20, onWedged: () => { restarts++; } });
  await assert.rejects(service.login(), { code: 'TIMEOUT' });
  assert.equal(restarts, 1);
});

test('a browser that stalls while starting is replaced once', async () => {
  let launches = 0;
  const context = stalled => ({ close: async () => {}, once() {}, addCookies: async () => {},
    newPage: () => stalled ? new Promise(() => {}) : Promise.resolve({ isClosed: () => false,
      goto: async () => ({ status: () => 503 }) }) });
  const broken = createSession({ launch: async () => context(++launches === 1), startMs: 30,
    sessionFile: join(directory, 'none.json') });
  await assert.rejects(broken.run(() => {}), { code: 'PORTAL_UNAVAILABLE' });
  assert.equal(launches, 2);
});
