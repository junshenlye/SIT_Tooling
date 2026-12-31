// Zoom recordings with made-up pages. Nothing reaches xSiTe or Zoom.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { XsiteError } from '../core/config.js';
import { describeRow, listRecordings, playerLink, startOf, watchRecording, zoomAddress } from '../core/zoom.js';
import { createService } from '../server/service.js';

test('reads dates, and keeps no name from a topic', () => {
  assert.equal(startOf('Jan 12, 2026 02:05 PM'), '2026-01-12 14:05');
  assert.equal(startOf('12 January 2026 12:00 am'), '2026-01-12 00:00');
  assert.equal(startOf('2026-01-12 09:30'), '2026-01-12 09:30');
  assert.equal(startOf('Week 3 Lecture'), '');
  const row = describeRow(["Made Up Person's Week 3 Lecture", '912 3456 7890', 'Jan 12, 2026 10:00 AM']);
  assert.deepEqual([row.label, row.date], ['Week 3 Lecture', '2026-01-12 10:00']);
});

test('keeps no passcode in a link, reads it off the passcode page, and opens no content page', () => {
  assert.equal(playerLink('https://a.zoom.us/rec/share/abc?pwd=secret#x'), 'https://a.zoom.us/rec/share/abc');
  assert.equal(playerLink('https://a.zoom.us/rec/component-page?x=1&originRequestUrl=%2Frec%2Fplay%2Fk%3Fpwd%3Dsecret'),
    'https://a.zoom.us/rec/play/k');
  assert.equal(playerLink('https://zoom.us/signin?x=1'), undefined);
  assert.throws(() => playerLink('https://zoom.us.example.test/rec/play/a'), { code: 'UNEXPECTED_PAGE' });
  assert.throws(() => playerLink('https://a.zoom.us/rec/x?originRequestUrl=https%3A%2F%2Fother.example.test%2Frec%2Fplay%2Fa'),
    { code: 'UNEXPECTED_PAGE' });
  assert.equal(zoomAddress('/d2l/common/dialogs/quickLink/quickLink.d2l?ou=1&type=lti&launchFramed=1'),
    'https://xsite.singaporetech.edu.sg/d2l/common/dialogs/quickLink/quickLink.d2l?ou=1&type=lti');
  for (const href of ['/d2l/le/content/1/viewContent/2/View', '/d2l/common/dialogs/quickLink/quickLink.d2l?type=coursefile',
    'https://other.example.test/zoom']) {
    assert.throws(() => zoomAddress(href), { code: 'NOT_OPENED' });
  }
});

// The Zoom page inside xSiTe, as far as the code goes through it, with the passcode page behind it.
function zoomSite({ tiles = 1, passcode = 'fake-code', popup = async () => {}, zoom = true } = {}) {
  const clicked = [];
  const list = [['Week 4 Lecture', '912 3456 7890', 'Jan 26, 2026 10:00 AM'],
    ["Made Up Person's Week 5 Lecture", '912 3456 7890', 'Feb 2, 2026 10:00 AM']];
  const player = { waitForURL: popup, close: async () => clicked.push('closed'),
    url: () => 'https://a.zoom.us/rec/component-page?originRequestUrl=%2Frec%2Fplay%2Fk' };
  const element = (name, more = {}) => ({ first: () => element(name, more), waitFor: async () => {},
    click: async () => { clicked.push(name); }, count: async () => 0, ...more });
  const rows = { first: () => element('row'), count: async () => list.length, nth: i => ({
    locator: selector => selector === 'td' ? { allInnerTexts: async () => list[i] } : element('open') }) };
  const frame = { url: () => 'https://applications.zoom.us/lti', getByText: text => element(text),
    locator: selector => selector.includes('tbody') ? rows : selector.includes('play Recording') ?
      element('picture tile', { count: async () => tiles }) : element(selector),
    evaluate: async task => String(task).includes('readText') ? passcode : undefined };
  const page = { goto: async address => clicked.push(address), frames: () => [frame], waitForTimeout: async () => {},
    locator: () => element('link', { getAttribute: async () => {
      if (!zoom) throw new Error('none');
      return '/d2l/common/dialogs/quickLink/quickLink.d2l?type=lti';
    } }),
    context: () => ({ grantPermissions: async () => {}, waitForEvent: async () => player }) };
  return { page, frame, clicked };
}

test('lists recordings newest first without names, and nothing where there is no Zoom', async () => {
  const listed = await listRecordings(zoomSite().page, 77);
  assert.deepEqual(listed.map(row => [row.label, row.date]),
    [['Week 5 Lecture', '2026-02-02 10:00'], ['Week 4 Lecture', '2026-01-26 10:00']]);
  assert.equal(await listRecordings(zoomSite({ zoom: false }).page, 77), null);
});

test('gives one recording its link and passcode, entering nothing in the player', async () => {
  const { page, clicked } = zoomSite();
  const [row] = await listRecordings(page, 77);
  assert.deepEqual(await watchRecording(page, 77, row.id),
    { date: '2026-02-02 10:00', passcode: 'fake-code', link: 'https://a.zoom.us/rec/play/k' });
  assert.equal(clicked.filter(name => name === 'picture tile').length, 2);
  assert.ok(clicked.includes('closed'));
  await assert.rejects(watchRecording(page, 77, '00000000'), { code: 'NO_SUCH_RECORDING' });

  const sound = zoomSite({ tiles: 0 });
  await watchRecording(sound.page, 77, row.id);
  assert.equal(sound.clicked.filter(name => name === '[data-icon=play-circle]').length, 2);
});

test('without a link the Zoom page stands in, and an error says only the step', async () => {
  const stuck = zoomSite({ popup: async () => { throw new Error('none'); } });
  const [row] = await listRecordings(stuck.page, 77);
  const got = await watchRecording(stuck.page, 77, row.id);
  assert.deepEqual([got.passcode, got.link], ['fake-code', undefined]);
  assert.match(got.zoomPage, /quickLink/);

  await assert.rejects(watchRecording(zoomSite({ passcode: '' }).page, 77, row.id), { code: 'NO_PASSCODE' });
  const broken = zoomSite();
  broken.frame.evaluate = async () => { throw new Error('secret-code in the page'); };
  await assert.rejects(watchRecording(broken.page, 77, row.id), error => error.code === 'ZOOM_FAILED' &&
    /passcode/.test(error.message) && !/secret/.test(error.message));
});

test('the service asks Zoom each time and writes nothing down', async t => {
  const root = await mkdtemp(join(tmpdir(), 'sit-zoom-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, 'Networks_77');
  await mkdir(folder);
  const asked = [];
  let listed = [{ id: 'abcdef12', date: '2026-01-12 10:00', label: 'Week 2' }];
  const service = createService({ root, xsite: {
    recordings: async input => { asked.push(input); return listed; },
    watch: async input => { asked.push(input); return { passcode: 'made-up-code', link: 'https://a.zoom.us/rec/play/k' }; },
  } });
  assert.match(await service.recordings({ module: 'networks' }), /- id abcdef12 · 2026-01-12 10:00 · Week 2/);
  assert.equal((await service.watch({ module: 'networks', id: 'abcdef12' })).passcode, 'made-up-code');
  await service.watch({ module: 'networks', id: 'abcdef12' });
  assert.deepEqual(asked, [{ moduleId: '77' }, { moduleId: '77', id: 'abcdef12' }, { moduleId: '77', id: 'abcdef12' }]);
  listed = null;
  assert.match(await service.recordings({ module: 'networks' }), /shows no Zoom recordings/);
  assert.deepEqual(await readdir(folder), []);
});

test('a sign-in that is needed is passed on', async t => {
  const root = await mkdtemp(join(tmpdir(), 'sit-zoom-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'Networks_77'));
  const service = createService({ root, xsite: {
    watch: async () => { throw new XsiteError('LOGIN_REQUIRED', 'made up'); } } });
  await assert.rejects(service.watch({ module: 'networks', id: 'abcdef12' }), { code: 'LOGIN_REQUIRED' });
});
