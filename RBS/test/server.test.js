// End to end through HTTP and a real headless Chrome, against the fake SIT.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createClient } from '../client/index.js';
import { sameBooking } from '../shared/rows.js';
import { creditsLeft } from '../core/rules.js';
import { createSession } from '../core/session.js';
import { today } from '../shared/time.js';
import { createHttpServer } from '../server/http.js';
import { createQueue } from '../server/queue.js';
import { createService } from '../server/service.js';
import { fakeSit } from './helpers/fake-sit.js';

const token = 'test-token-'.padEnd(40, 'x');
const bookToken = 'test-book-'.padEnd(40, 'y');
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
  server = createHttpServer({ service: createService({ session, cacheMs: 0 }), token, bookToken });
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

test('an overview of one building falls back to the first and still names them all', async () => {
  const result = await call('overview', { date, only: 'nowhere' });
  assert.deepEqual([result.buildings, result.images.map(entry => entry.building)], [['E2'], ['E2']]);
  await assert.rejects(call('overview', { date, only: 5 }), { code: 'INVALID_BUILDING' });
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

const wanted = () => ({ room: 'E2-01-01-DRa', date, slots: ['14:00', '14:30'], attendees: 2, purpose: 'Study discussion' });
const reset = () => Object.assign(sit.state, { saves: [], bookings: [], saveResult: 'success', recordSave: true,
  confirmation: undefined, rule: undefined, slots: undefined, cancels: [], cancelResult: 'success',
  keepCancelled: false, cancelPage: undefined });

test('a client without the booking token cannot book', async () => {
  reset();
  await assert.rejects(call('book', wanted()), { code: 'BOOKING_NOT_ALLOWED' });
  await assert.rejects(createClient({ url, token, bookToken: 'wrong' })('book', wanted()), { code: 'BOOKING_NOT_ALLOWED' });
  assert.equal(sit.state.saves.length, 0);
});

test('books once, and says booked only because the booking list shows it', async () => {
  reset();
  const booker = createClient({ url, token, bookToken });
  const made = await booker('book', wanted());
  assert.deepEqual([made.status, made.from, made.to, made.state], ['booked', '14:00', '15:00', 'Confirmed']);
  assert.equal(sit.state.saves.length, 1);
  assert.deepEqual(['NUM_ATTND', 'Purpose', 'supptList', 'OVERWRITE'].map(key => sit.state.saves[0].get(key)),
    ['2', 'Study discussion', '[]', '0']);
  assert.doesNotMatch(JSON.stringify(made), /example\.test/);
});

test('an unclear save is never repeated and never called a success', async () => {
  const booker = createClient({ url, token, bookToken });
  for (const [saveResult, recordSave] of [['drop', false], ['success', false]]) {
    reset();
    Object.assign(sit.state, { saveResult, recordSave });
    assert.equal((await booker('book', wanted())).status, 'unconfirmed');
    assert.equal(sit.state.saves.length, 1);
  }
});

test('does not save when anything before it is not plainly fine', async () => {
  const booker = createClient({ url, token, bookToken });
  const cases = [
    [{ rule: 'CheckQuota' }, 'credits'], [{ rule: 'SomethingNew' }, 'unknown'],
    [{ confirmation: { ConflictSlotList: [{}] } }, 'confirmation'], [{ confirmation: { overwrite: true } }, 'confirmation'],
    [{ confirmation: { numSppt: 1 } }, 'supporter'], [{ confirmation: { AvailableSlotList: [] } }, 'confirmation'],
  ];
  for (const [change, reason] of cases) {
    reset();
    Object.assign(sit.state, change);
    const result = await booker('book', wanted());
    assert.deepEqual([result.status, result.reason, sit.state.saves.length], ['refused', reason, 0]);
  }
  reset();
  await assert.rejects(booker('book', { ...wanted(), slots: ['14:00', '15:00'] }), { code: 'INVALID_TIME' });
  await assert.rejects(booker('book', { ...wanted(), attendees: 0 }), { code: 'INVALID_ATTENDEES' });
  assert.equal(sit.state.saves.length, 0);
  reset();
});

const held = () => [
  { id: 'BKG00000001', room: 'E2-01-01-DRa', date: '05 Dec 2026', time: '13:30-14:00' },
  { id: 'BKG00000002', room: 'E2-01-01-DRb', date: '06 Dec 2026', time: '09:00-10:00' },
];
const booker = () => createClient({ url, token, bookToken });
const drop = () => ({ bookingId: 'BKG00000001', reason: 'Plans changed' });

test('lists every booking as plain text, and says which can be cancelled', async () => {
  reset();
  assert.equal((await call('bookings', {})).bookings.length, 0);
  sit.state.bookings = Array.from({ length: 12 }, (_, i) => ({ room: 'E2-01-01-DRa', date: '05 Dec 2026',
    time: '13:30-14:00', locked: i === 11 }));
  const { bookings } = await call('bookings', {});
  assert.equal(bookings.length, 12);
  assert.deepEqual([bookings[0].purpose, bookings[0].status, bookings[0].cancellable], ['study', 'Confirmed', true]);
  assert.equal(bookings[11].cancellable, false);
});

test('a client without the booking token cannot cancel', async () => {
  reset();
  sit.state.bookings = held();
  await assert.rejects(createClient({ url, token })('cancel', drop()), { code: 'BOOKING_NOT_ALLOWED' });
  assert.equal(sit.state.cancels.length, 0);
});

test('cancels once, and says cancelled only because the booking list shows it', async () => {
  reset();
  sit.state.bookings = held();
  const result = await booker()('cancel', drop());
  assert.deepEqual([result.status, result.room], ['cancelled', 'E2-01-01-DRa']);
  assert.equal(sit.state.cancels.length, 1);
  assert.equal(sit.state.cancels[0].get('reason'), 'Plans changed');
  assert.equal(result.state, 'Cancelled With Penalty');
  assert.deepEqual(sit.state.bookings.map(b => b.status), ['Cancelled With Penalty', undefined]);
  const again = await booker()('cancel', drop());
  assert.deepEqual([again.status, again.reason], ['refused', 'not_cancellable']);
  assert.equal(sit.state.cancels.length, 1);
});

test('sends no cancellation for an unknown, locked or mismatched booking', async () => {
  reset();
  sit.state.bookings = held();
  sit.state.cancelPage = 'E2-01-01-DRb 06 Dec 2026';
  assert.equal((await booker()('cancel', drop())).reason, 'page');
  sit.state.cancelPage = undefined;
  sit.state.bookings[0].locked = true;
  assert.equal((await booker()('cancel', drop())).reason, 'not_cancellable');
  assert.equal((await booker()('cancel', { ...drop(), bookingId: 'BKG99999999' })).reason, 'not_found');
  await assert.rejects(booker()('cancel', { ...drop(), reason: '' }), { code: 'INVALID_REASON' });
  assert.equal(sit.state.cancels.length, 0);
});

test('an unclear cancellation is never repeated and never called a success', async () => {
  for (const [cancelResult, keepCancelled, status] of
    [['success', true, 'unconfirmed'], ['drop', true, 'unconfirmed'], ['drop', false, 'cancelled'], ['fail', false, 'refused']]) {
    reset();
    Object.assign(sit.state, { bookings: held(), cancelResult, keepCancelled });
    assert.equal((await booker()('cancel', drop())).status, status, cancelResult);
    assert.equal(sit.state.cancels.length, 1);
  }
});

test('refuses a choice that would strand a lone half hour, before booking anything', async () => {
  reset();
  sit.state.slots = [['1400', 1], ['1430', 1], ['1500', 3]];
  const one = { ...wanted(), slots: ['14:00'] };
  assert.equal((await call('check', one)).reason, 'lone_gap');
  assert.equal((await booker()('book', one)).reason, 'lone_gap');
  assert.equal(sit.state.saves.length, 0);
  assert.equal((await call('check', wanted())).verdict, 'ok');
});

test('matches a dashboard row only on the same room, day and times', () => {
  const want = { room: 'E6-04-05-DR303', date: '2026-12-07', from: '14:00', to: '15:00' };
  const row = { room: 'E6-04-05-DR303', date: '07 Dec 2026', time: '2:00 PM - 3:00 PM', status: 'Confirmed' };
  assert.ok(sameBooking(row, want));
  // The format seen on real RBS.
  assert.ok(sameBooking({ ...row, date: '07 Dec 2026', time: '14:00-15:00' }, want));
  assert.ok(sameBooking({ ...row, date: 'Mon, 7 December 2026', time: '14:00-15:00' }, want));
  for (const other of [{ date: '08 Dec 2026' }, { time: '14:00 - 15:30' }, { room: 'E6-04-06-DR304' },
    { status: 'Cancelled' }]) assert.ok(!sameBooking({ ...row, ...other }, want));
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

test('your bookings reuse a page just loaded, and an expired one costs one sign-in and no more', async () => {
  await call('bookings', {});
  const pages = sit.state.pages;
  await call('bookings', {});
  assert.equal(sit.state.pages, pages, 'no second page load');
  const before = sit.state.passwords;
  sit.expireAll();
  assert.ok((await call('bookings', {})).bookings);
  assert.equal(sit.state.passwords, before + 1);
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

test('a plan for named buildings lists every free room, and says when it leaves any out', async () => {
  const rooms = Array.from({ length: 25 }, (_, i) => ({ room: `E2-04-${i}` }));
  const service = createService({ session: { run: async () => ({ status: 'complete', rooms }), close: async () => {} } });
  const [named, anywhere] = (await service.plan({ items: [{ ...search, buildings: ['E2'] }, search] })).results;
  assert.deepEqual([named.rooms.length, named.rooms_left_out], [25, undefined]);
  assert.deepEqual([anywhere.rooms.length, anywhere.rooms_left_out], [20, 5]);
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

test('reads close together share one page load, and an expired one is still noticed', async () => {
  await call('find', { ...search, from: '14:00', to: '14:30' });
  const loaded = sit.state.pages;
  await call('overview', { date, only: 'E2' });
  assert.equal(sit.state.pages, loaded);
  const passwords = sit.state.passwords;
  sit.expireAll();
  assert.equal((await call('overview', { date, only: '' })).rooms.length, 2);
  assert.equal(sit.state.passwords, passwords + 1);
});

test('a big overview adds one picture of every building', async () => {
  const result = await call('overview', { date, big: true });
  assert.equal(Buffer.from(result.big, 'base64').subarray(1, 4).toString(), 'PNG');
});

test('logout forgets the session but never lifts a sign-in block: only unlock does', async () => {
  const [sessionFile, blockFile] = ['out-session.json', 'out-block.json'].map(name => join(directory, name));
  await writeFile(sessionFile, '{}');
  await writeFile(blockFile, JSON.stringify({ reason: 'rejected', at: 1 }));
  await createService({ session: createSession({ sessionFile, blockFile }) }).logout();
  await assert.rejects(readFile(sessionFile), { code: 'ENOENT' });
  assert.equal(JSON.parse(await readFile(blockFile, 'utf8')).reason, 'rejected');
});
