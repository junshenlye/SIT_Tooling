// Zoom recordings with made-up pages. Nothing reaches xSiTe or Zoom.
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { XsiteError } from '../core/config.js';
import { pagesOf } from '../core/files.js';
import { checkup } from '../core/health.js';
import { describeRecordings, describeRow, fetchRecordings, loadRecordings, lookUpPasscode, playerLink, saveFromPlayer,
  startOf, zoomAddress, zoomPages } from '../core/zoom.js';
import { createService } from '../server/service.js';

const NOW = Date.parse('2026-01-20T00:00:00Z');
const DAY = 86_400_000;
const captions = words => Buffer.from(`WEBVTT\n\n1\n00:00:05.000 --> 00:00:09.000\nMade Up Person: ${words}\n\n` +
  '2\n00:12:00.000 --> 00:12:05.000\nMade Up Person: this will be tested\n');

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'sit-zoom-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, 'Networks_77');
  await mkdir(folder);
  return { root, folder };
}

// A player page that records what was done to it.
function player({ video = true, button = true, files = [] } = {}) {
  const done = { filled: [], saved: [], cancelled: [] };
  let listen;
  const locator = there => {
    const found = { or: () => found, first: () => found, fill: async value => done.filled.push(value),
      waitFor: async () => { if (!there) throw new Error('none'); },
      click: async () => files.forEach(name => listen({
        suggestedFilename: () => name,
        saveAs: async path => { done.saved.push(path); await writeFile(path, captions('hello')); },
        cancel: async () => done.cancelled.push(name),
      })) };
    return found;
  };
  return { done, page: {
    locator: selector => locator(selector === 'video, audio' ? video : true),
    getByRole: (_, { name }) => name === 'Watch Recording' ? { click: async () => {} } : locator(button),
    on: (_, handler) => { listen = handler; },
    waitForTimeout: async () => {},
  } };
}

const FILES = ['GMT_Recording.mp4', 'GMT_Recording.transcript.vtt', 'GMT_Recording.cc.vtt', '../../chat.txt'];

test('takes the transcript and leaves the video and the chat', async t => {
  const { folder } = await temporary(t);
  const { page, done } = player({ files: FILES });
  const got = await saveFromPlayer(page, 'fake-code', { draft: join(folder, 'draft') });
  assert.deepEqual(done.filled, ['fake-code']);
  assert.deepEqual(done.saved, [join(folder, 'draft')]);
  assert.deepEqual(done.cancelled, ['GMT_Recording.mp4', 'GMT_Recording.cc.vtt', '../../chat.txt']);
  assert.match(got.transcript.toString(), /tested/);
  assert.deepEqual(await readdir(folder), []);
});

test('saves the video only when asked, inside the folder', async t => {
  const { folder } = await temporary(t);
  const { page, done } = player({ files: ['../../lecture.mp4'] });
  const got = await saveFromPlayer(page, 'x', { draft: join(folder, 'draft'), videos: join(folder, 'v') });
  assert.deepEqual(got.videos, ['lecture.mp4']);
  assert.deepEqual(done.saved, [join(folder, 'v', 'lecture.mp4')]);
});

test('with no Download button nothing is saved, and a page without a player is not taken for that', async t => {
  const { folder } = await temporary(t);
  for (const [setup, code] of [[{ button: false }, 'NO_DOWNLOAD'], [{ video: false, button: false }, 'NO_PLAYER']]) {
    const { page, done } = player(setup);
    await assert.rejects(saveFromPlayer(page, 'x', { draft: join(folder, 'draft') }), { code });
    assert.deepEqual(done.saved, []);
  }
});

test('reads dates, and keeps no name from a topic', () => {
  assert.equal(startOf('Jan 12, 2026 02:05 PM'), '2026-01-12 14:05');
  assert.equal(startOf('12 January 2026 12:00 am'), '2026-01-12 00:00');
  assert.equal(startOf('2026-01-12 09:30'), '2026-01-12 09:30');
  assert.equal(startOf('Week 3 Lecture'), '');
  const row = describeRow(["Made Up Person's Week 3 Lecture", '912 3456 7890', 'Jan 12, 2026 10:00 AM']);
  assert.deepEqual([row.label, row.date], ['Week 3 Lecture', '2026-01-12 10:00']);
});

test('keeps no passcode in a link, and opens no content page', () => {
  assert.equal(playerLink('https://a.zoom.us/rec/share/abc?pwd=secret#x'), 'https://a.zoom.us/rec/share/abc');
  assert.equal(playerLink('https://zoom.us/signin?x=1'), undefined);
  assert.throws(() => playerLink('https://zoom.us.example.test/rec/play/a'), { code: 'UNEXPECTED_PAGE' });
  assert.equal(zoomAddress('/d2l/common/dialogs/quickLink/quickLink.d2l?ou=1&type=lti&launchFramed=1'),
    'https://xsite.singaporetech.edu.sg/d2l/common/dialogs/quickLink/quickLink.d2l?ou=1&type=lti');
  for (const href of ['/d2l/le/content/1/viewContent/2/View', '/d2l/common/dialogs/quickLink/quickLink.d2l?type=coursefile',
    'https://other.example.test/zoom']) {
    assert.throws(() => zoomAddress(href), { code: 'NOT_OPENED' });
  }
});

// Zoom as the module sees it: rows, and what each one's player gives.
function zoom(recordings) {
  const asked = [];
  const rows = () => recordings.map(({ topic, date }) => describeRow([topic, date]));
  return { asked, rows, pages: {
    list: async () => recordings && { address: 'https://xsite.example.test/zoom', rows: rows() },
    fetch: async (_, __, id) => {
      asked.push(id);
      const { give, error } = recordings[rows().findIndex(row => row.id === id)];
      if (error) throw Object.assign(new XsiteError(error, 'made up'), { link: 'https://a.zoom.us/rec/play/k' });
      return { link: 'https://a.zoom.us/rec/play/k', ...give };
    },
  } };
}
const lectures = () => [
  { topic: 'Week 1 Lecture', date: 'Jan 5, 2026 10:00 AM', give: { transcript: captions('old words') } },
  { topic: "Made Up Person's Meeting Week 2", date: 'Jan 12, 2026 10:00 AM', give: { transcript: captions('recursion') } },
  { topic: 'Week 3 Lecture', date: 'Jan 19, 2026 10:00 AM', error: 'NO_DOWNLOAD' },
];

test('saves new transcripts without names, keeps a link for the rest, and asks each once', async t => {
  const { root, folder } = await temporary(t);
  const { pages, asked, rows } = zoom(lectures());
  const run = () => fetchRecordings(null, 77, folder, { pages, now: () => NOW });
  assert.deepEqual(await run(), { state: 'ok', listed: 3, added: 2, unavailable: 1, failed: 0 });
  assert.deepEqual(asked, [rows()[2].id, rows()[1].id, rows()[0].id]); // Newest first.
  await run();
  assert.equal(asked.length, 3);

  const entry = (await loadRecordings(folder)).items[rows()[1].id];
  assert.equal(entry.file, 'Zoom 2026-01-12 1000 Week 2 transcript.vtt');
  const text = (await pagesOf(folder, entry.file)).map(page => `${page.number}: ${page.text}`).join('\n');
  assert.match(text, /0: recursion\n12: this will be tested/);
  const kept = await readFile(join(folder, 'recordings.json'), 'utf8');
  const shown = await describeRecordings(root);
  assert.doesNotMatch(kept + shown + text, /Made Up/);
  assert.match(shown, /Week 3 Lecture · Zoom offers no download.*Watch: https:\/\/a\.zoom\.us\/rec\/play\/k/);
  // No folder of its own at the top, which would be listed as a module.
  assert.deepEqual(await readdir(root), ['Networks_77']);
  await assert.rejects(access(join(folder, '.zoom.part')));
});

test('a failure is tried three times, a missing download again after a week, and either when asked for', async t => {
  const { folder } = await temporary(t);
  const list = [{ topic: 'A', date: 'Jan 5, 2026', error: 'NO_PLAYER' }, { topic: 'B', date: 'Jan 6, 2026', error: 'NO_DOWNLOAD' }];
  const { pages, asked, rows } = zoom(list);
  const [failing, closed] = rows().map(row => row.id);
  const run = (day, id) => fetchRecordings(null, 77, folder, { pages, id, now: () => NOW + day * DAY });
  for (const day of [0, 1, 2, 3]) await run(day);
  assert.equal(asked.filter(id => id === failing).length, 3);
  assert.equal(asked.filter(id => id === closed).length, 1);
  await run(8);
  assert.equal(asked.filter(id => id === closed).length, 2);
  await run(9, failing);
  assert.equal(asked.filter(id => id === failing).length, 4);
  await assert.rejects(run(9, '00000000'), { code: 'NO_SUCH_RECORDING' });
});

test('takes only a few in one go, and stops at its time', async t => {
  const { folder } = await temporary(t);
  const { pages, asked } = zoom(lectures());
  await fetchRecordings(null, 77, folder, { pages, max: 1, now: () => NOW });
  assert.equal(asked.length, 1);
  await fetchRecordings(null, 77, folder, { pages, deadline: NOW, now: () => NOW });
  assert.equal(asked.length, 1);
});

test('a list that empties is a problem for a week, a module without Zoom never', async t => {
  const { folder } = await temporary(t);
  const none = { list: async () => null };
  const run = (pages, day) => fetchRecordings(null, 77, folder, { pages, now: () => NOW + day * DAY });
  assert.equal((await run(none, 0)).state, 'none');
  await run(zoom(lectures()).pages, 0);
  assert.equal((await run(none, 1)).state, 'failed');
  assert.equal((await run(none, 8)).state, 'none');
});

test('the checkup names what could not be read from Zoom', async t => {
  const { root } = await temporary(t);
  const { problems } = await checkup({ root, recordings: [{ name: 'Networks', state: 'failed' },
    { name: 'Maths', state: 'ok', failed: 2 }] });
  assert.match(problems.join('\n'), /Networks: Zoom recordings could not be listed/);
  assert.match(problems.join('\n'), /Maths: 2 Zoom recordings could not be fetched/);
});

test('switched off, nothing asks Zoom', async t => {
  const { root } = await temporary(t);
  const service = createService({ root, zoom: false, xsite: {} });
  await assert.rejects(service.zoom({ module: 'networks' }), { code: 'ZOOM_OFF' });
  assert.match(await service.recordings({}), /No Zoom recordings are known yet/);
});

test('a slow fetch answers "running", and everything else that reads xSiTe is told it is busy', async t => {
  const { root, folder } = await temporary(t);
  let finish;
  let calls = 0;
  const service = createService({ root, zoom: true, patience: 20, xsite: {
    recordings: () => { calls += 1; return new Promise(resolve => { finish = resolve; }); } } });
  assert.equal((await service.zoom({ module: 'networks' })).state, 'running');
  assert.equal((await service.zoom({ module: 'networks' })).state, 'running');
  assert.equal(calls, 1);
  assert.equal((await service.status()).state, 'busy');
  await assert.rejects(service.download({ module: 'networks' }), { code: 'BUSY' });
  await assert.rejects(service.zoom({ module: 'networks', id: '12345678' }), { code: 'BUSY' });
  finish([{ name: 'Networks', state: 'failed' }]);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(await service.recordings({ module: 'networks' }), /No Zoom recordings/);

  // Already saved: answered from the disk.
  await mkdir(join(folder, 'files'));
  await writeFile(join(folder, 'files', 'Zoom transcript.vtt'), captions('x'));
  await writeFile(join(folder, 'recordings.json'), JSON.stringify({ items: { abcdef12: { file: 'Zoom transcript.vtt' } } }));
  assert.deepEqual(await service.zoom({ module: 'networks', id: 'abcdef12' }), { state: 'done', file: 'Zoom transcript.vtt' });
  assert.equal(calls, 1);
});

test('a refresh saves recordings, and goes on when Zoom fails', async t => {
  const { root } = await temporary(t);
  const done = [];
  const xsite = { snapshot: async () => ({ modules: 1 }), allForums: async () => ({ failed: [] }), download: async () => [],
    recordings: async () => { done.push('zoom'); throw new Error('made up'); } };
  t.mock.method(console, 'error', () => {});
  const result = await createService({ root, zoom: true, xsite, days: null }).refresh();
  assert.equal(result.state, 'done');
  assert.deepEqual(done, ['zoom']);
  assert.ok(result.problems.some(problem => problem.includes('Zoom')));
});

// The Zoom page inside xSiTe, as far as the code goes through it, with the player behind it. The player opens on a
// passcode page, whose address is not the one to keep.
function zoomSite({ tiles = 1, passcode = 'fake-code', ...setup } = {}) {
  const clicked = [];
  const list = [['Week 4 Lecture', '912 3456 7890', 'Jan 26, 2026 10:00 AM']];
  let address = 'https://a.zoom.us/rec/component-page?x=1';
  const popup = player(setup).page;
  const answer = popup.getByRole;
  Object.assign(popup, { waitForURL: async () => {}, url: () => address, close: async () => {},
    getByRole: (role, options) => options.name === 'Watch Recording' ?
      { click: async () => { address = 'https://a.zoom.us/rec/play/k?pwd=secret'; } } : answer(role, options) });
  const element = (name, more = {}) => ({ first: () => element(name, more), waitFor: async () => {},
    click: async () => { clicked.push(name); }, count: async () => 0, ...more });
  const rows = { first: () => element('row'), count: async () => list.length, nth: i => ({
    locator: selector => selector === 'td' ? { allInnerTexts: async () => list[i] } : element('open') }) };
  const frame = { url: () => 'https://applications.zoom.us/lti', getByText: text => element(text),
    locator: selector => selector.includes('tbody') ? rows : selector.includes('play Recording') ?
      element('picture tile', { count: async () => tiles }) : element(selector),
    evaluate: async task => String(task).includes('readText') ? passcode : undefined };
  const page = { goto: async address => clicked.push(address), frames: () => [frame], waitForTimeout: async () => {},
    locator: () => element('link', { getAttribute: async () => '/d2l/common/dialogs/quickLink/quickLink.d2l?type=lti' }),
    context: () => ({ grantPermissions: async () => {}, waitForEvent: async () => popup }) };
  return { page, clicked };
}

test('walks from the module page through the list to the player of the picture', async t => {
  const { folder } = await temporary(t);
  const { page, clicked } = zoomSite({ files: FILES });
  const listed = await zoomPages.list(page, 77);
  assert.deepEqual(listed.rows.map(row => [row.label, row.date]), [['Week 4 Lecture', '2026-01-26 10:00']]);
  const got = await zoomPages.fetch(page, 77, listed.rows[0].id, { draft: join(folder, 'draft'), settle: 0 });
  assert.equal(got.link, 'https://a.zoom.us/rec/play/k');
  assert.match(got.transcript.toString(), /tested/);
  assert.ok(clicked.includes('open') && clicked.includes('[aria-label="Copy Passcode To Clipboard"]'));
  assert.equal(clicked.filter(name => name === 'picture tile').length, 2);

  const sound = zoomSite({ tiles: 0, files: FILES });
  await zoomPages.fetch(sound.page, 77, listed.rows[0].id, { draft: join(folder, 'draft'), settle: 0 });
  assert.equal(sound.clicked.filter(name => name === '[data-icon=play-circle]').length, 2);
});

test('a player that does not open is tried once more', async t => {
  const { folder } = await temporary(t);
  const { page } = zoomSite({ files: FILES });
  const good = page.context();
  const broken = zoomSite({ video: false }).page.context();
  let players = 0;
  const id = (await zoomPages.list(page, 77)).rows[0].id;
  page.context = () => ({ ...good, waitForEvent: async () => (players += 1) === 1 ? broken.waitForEvent() : good.waitForEvent() });
  const got = await zoomPages.fetch(page, 77, id, { draft: join(folder, 'draft'), settle: 0 });
  assert.equal(players, 2);
  assert.match(got.transcript.toString(), /tested/);
});

test('keeps where a fetch stopped, and the link when the player was reached', async t => {
  const { root, folder } = await temporary(t);
  const run = async setup => {
    const { page } = zoomSite(setup);
    const id = (await zoomPages.list(page, 77)).rows[0].id;
    await fetchRecordings(page, 77, folder, { id, now: () => NOW });
    return (await loadRecordings(folder)).items[id];
  };
  assert.equal((await run({ passcode: '' })).error, 'NO_PASSCODE');
  const stopped = await run({ video: false });
  assert.deepEqual([stopped.error, stopped.link], ['NO_PLAYER', 'https://a.zoom.us/rec/play/k']);
  assert.match(await describeRecordings(root), /Could not be fetched last time\. \(NO_PLAYER\)/);
  const closed = await run({ button: false });
  assert.deepEqual([closed.state, closed.error, closed.link], ['no_download', undefined, 'https://a.zoom.us/rec/play/k']);

  // A step that fails with an error of the browser's, whose text can hold a passcode, leaves only the step's name.
  const { page } = zoomSite();
  page.context = () => ({ grantPermissions: async () => {},
    waitForEvent: async () => { throw new Error('secret https://a.zoom.us/rec/play/k?pwd=secret'); } });
  const id = (await zoomPages.list(page, 77)).rows[0].id;
  await fetchRecordings(page, 77, folder, { id, now: () => NOW });
  const kept = await readFile(join(folder, 'recordings.json'), 'utf8');
  assert.equal(JSON.parse(kept).items[id].error, 'AT_PLAYER');
  assert.doesNotMatch(kept, /secret/);
});

test('gives the passcode and link of one recording, and opens the player only without a link', async () => {
  const { page, clicked } = zoomSite({ button: false });
  const id = (await zoomPages.list(page, 77)).rows[0].id;
  assert.deepEqual(await lookUpPasscode(page, 77, id), { passcode: 'fake-code', link: 'https://a.zoom.us/rec/play/k' });

  const known = zoomSite();
  known.page.context = () => ({ grantPermissions: async () => {},
    waitForEvent: async () => { throw new Error('the player was opened'); } });
  assert.deepEqual(await lookUpPasscode(known.page, 77, id, { link: 'https://a.zoom.us/rec/play/kept' }),
    { passcode: 'fake-code', link: 'https://a.zoom.us/rec/play/kept' });
  // A player that does not open leaves the passcode, with no link.
  assert.deepEqual(await lookUpPasscode(known.page, 77, id), { passcode: 'fake-code', link: undefined });
  assert.equal(clicked.filter(name => name === 'picture tile').length, 2);
});

test('an error on the way to the passcode says the step and nothing the browser said', async () => {
  const { page } = zoomSite();
  const id = (await zoomPages.list(page, 77)).rows[0].id;
  const [frame] = page.frames();
  frame.evaluate = async () => { throw new Error('secret-code in the page'); };
  await assert.rejects(lookUpPasscode(page, 77, id), error => error.code === 'ZOOM_FAILED' &&
    /passcode/.test(error.message) && !/secret/.test(error.message));
});

test('the passcode is asked of Zoom each time and never written down', async t => {
  const { root, folder } = await temporary(t);
  const before = JSON.stringify({ page: 'https://xsite.example.test/zoom',
    items: { abcdef12: { date: '2026-01-12', link: 'https://a.zoom.us/rec/play/k' }, '12345678': { date: '2026-01-05' } } });
  await writeFile(join(folder, 'recordings.json'), before);
  const asked = [];
  const service = createService({ root, zoom: true, xsite: { passcode: async input => {
    asked.push(input);
    return { passcode: 'made-up-code', link: input.link };
  } } });
  const ask = id => service.passcode({ module: 'networks', id });
  assert.deepEqual(await ask('abcdef12'),
    { date: '2026-01-12', passcode: 'made-up-code', link: 'https://a.zoom.us/rec/play/k' });
  const unlinked = await ask('12345678');
  assert.equal(unlinked.zoomPage, 'https://xsite.example.test/zoom');
  await ask('abcdef12');
  assert.deepEqual(asked.map(input => [input.moduleId, input.id]), [['77', 'abcdef12'], ['77', '12345678'], ['77', 'abcdef12']]);
  await assert.rejects(ask('00000000'), { code: 'NO_SUCH_RECORDING' });
  await assert.rejects(ask('toString'), { code: 'NO_SUCH_RECORDING' });
  assert.equal(await readFile(join(folder, 'recordings.json'), 'utf8'), before);
  assert.deepEqual(await readdir(folder), ['recordings.json']);
  assert.doesNotMatch(await service.recordings({}) + await service.health({}), /made-up-code/);
  await assert.rejects(createService({ root, zoom: false, xsite: {} }).passcode({ module: 'networks', id: 'abcdef12' }),
    { code: 'ZOOM_OFF' });
});
