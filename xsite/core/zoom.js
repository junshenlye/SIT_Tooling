// Zoom cloud recordings of a module, through the Zoom page inside xSiTe and Zoom's own Download button. Where Zoom
// offers no download, only the link is kept. A recording's passcode is copied, given to Zoom's
// player or to the user who asked for it, and never kept or logged.
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, statfs } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { addFile, withoutNames } from './added.js';
import { ORIGIN, SNAPSHOT_DIR, XsiteError } from './config.js';
import { readJson, when, write } from './text.js';
import { fromTranscript } from './transcript.js';

const WAIT = 30_000;
const LINK_WAIT = 10_000; // A module without Zoom has no link, and that is no error.
const PAGES = 10; // Of the list of recordings.
const TRIES = 3; // For a recording that fails. Asking for it by its id tries again.
const AGAIN = 7 * 86_400_000; // A host can switch downloading on later.
const NEEDED = 5 * 1024 ** 3; // Free space before a video is saved.
const MEDIA = new Set(['.mp4', '.m4a', '.mov']);

const listFile = folder => join(folder, 'recordings.json');
export const loadRecordings = folder => readJson(listFile(folder), { items: {} });
const found = path => stat(path).then(() => true, () => false);

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const NAMED = `(?<month>${MONTHS.join('|')})[a-z]*`;
const DATES = [String.raw`(?<year>20\d\d)[-/](?<number>\d\d?)[-/](?<day>\d\d?)`,
  String.raw`\b${NAMED}\.? (?<day>\d\d?),? (?<year>20\d\d)`, String.raw`\b(?<day>\d\d?) ${NAMED},? (?<year>20\d\d)`]
  .map(date => new RegExp(String.raw`${date}(?:,? +(?:at )?(?<hour>\d\d?):(?<minute>\d\d)(?::\d\d)?(?: ?(?<half>[ap])\.?m\b)?)?`, 'i'));

// "Jan 12, 2026 02:00 PM" as "2026-01-12 14:00", or '' where there is no date.
export function startOf(text) {
  const match = DATES.map(date => date.exec(text)).find(Boolean)?.groups;
  if (!match) return '';
  const two = value => String(value).padStart(2, '0');
  const month = match.number ?? MONTHS.indexOf(match.month.toLowerCase()) + 1;
  const day = `${match.year}-${two(month)}-${two(match.day)}`;
  if (match.hour === undefined) return day;
  const hour = match.half ? Number(match.hour) % 12 + (match.half.toLowerCase() === 'p' ? 12 : 0) : match.hour;
  return `${day} ${two(hour)}:${match.minute}`;
}

// A row of Zoom's list. A meeting's topic often holds a person's name, so only its week, kind and numbers are kept.
export function describeRow(cells) {
  const text = cells.map(cell => cell.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const date = startOf(text.join(' | '));
  const topic = text.find(cell => !startOf(cell) && /\p{L}/u.test(cell)) ?? '';
  return { id: createHash('sha256').update(`${topic}\n${date}`).digest('hex').slice(0, 8), date,
    label: withoutNames((topic.match(/[\p{L}\p{N}]+/gu) ?? []).join(' ')) };
}

// The link on the module's home page to its Zoom page. A content page is refused: xSiTe records it as viewed.
export function zoomAddress(href) {
  const url = new URL(href, ORIGIN);
  url.searchParams.delete('launchFramed');
  if (url.origin !== ORIGIN || /\/(content|lessons)\//i.test(url.pathname) || /content|coursefile/i.test(url.searchParams.get('type') ?? '')) {
    throw new XsiteError('NOT_OPENED', 'The Zoom link of this module is a content page, which xSiTe would record as viewed.');
  }
  return url.href;
}

// The player's address without what follows "?", which can hold the passcode.
export function playerLink(address) {
  const url = new URL(address);
  const zoom = url.protocol === 'https:' && (url.hostname === 'zoom.us' || url.hostname.endsWith('.zoom.us'));
  if (!zoom) throw new XsiteError('UNEXPECTED_PAGE', 'The player did not open on zoom.us.');
  return /^\/rec\/(play|share)\//.test(url.pathname) ? url.origin + url.pathname : undefined;
}

// Gives the player page the passcode and waits for it to open. Answers how to wait for something on it.
async function enterPlayer(player, passcode, wait = WAIT) {
  const appears = (locator, state = 'visible') => locator.waitFor({ state, timeout: wait }).then(() => true, () => false);
  const field = player.locator('#passcode');
  if (await appears(field)) {
    await field.fill(passcode);
    await player.getByRole('button', { name: 'Watch Recording' }).click();
  }
  // A recording of sound only has a player too, with no picture.
  if (!await appears(player.locator('video, audio').first(), 'attached')) {
    throw new XsiteError('NO_PLAYER', 'The Zoom player did not open.');
  }
  return appears;
}

// The player page: passcode, then what its Download button hands over. A transcript is always kept, the video only
// when asked for, and anything else (such as the chat) never.
export async function saveFromPlayer(player, passcode, { draft, videos, settle = 15_000, wait = WAIT }) {
  const appears = await enterPlayer(player, passcode, wait);
  // Not the "Download Center" and "Download the Zoom app" links of Zoom's own menus.
  const name = /^\s*download(?!\s+(center|the zoom))/i;
  const button = player.getByRole('button', { name }).or(player.getByRole('link', { name })).first();
  if (!await appears(button)) throw new XsiteError('NO_DOWNLOAD', 'Zoom offers no download for this recording.');
  // One click can start several files.
  const started = [];
  player.on('download', file => started.push(file));
  await button.click();
  await player.waitForTimeout(settle);
  if (!started.length) throw new XsiteError('NO_FILE', 'The Download button started no file.');

  const saved = { videos: [] };
  const captions = started.filter(file => /\.vtt$/i.test(file.suggestedFilename()));
  const transcript = captions.find(file => /transcript/i.test(file.suggestedFilename())) ?? captions[0];
  for (const file of started) {
    const name = basename(file.suggestedFilename()).replace(/^\.+/, '');
    if (file === transcript) {
      await file.saveAs(draft);
      saved.transcript = await readFile(draft);
      await rm(draft, { force: true });
    } else if (videos && MEDIA.has(extname(name).toLowerCase())) {
      await mkdir(videos, { recursive: true, mode: 0o700 });
      await file.saveAs(join(videos, name));
      saved.videos.push(name);
    } else await file.cancel();
  }
  return saved;
}

// The module's Zoom page with its cloud recordings, or null if the module has no Zoom link.
async function openList(page, ou) {
  await page.goto(`${ORIGIN}/d2l/home/${ou}`, { waitUntil: 'load', timeout: WAIT });
  const href = await page.locator('a', { hasText: 'Zoom Meeting' }).first().getAttribute('href', { timeout: LINK_WAIT })
    .catch(() => null);
  if (!href) return null;
  const address = zoomAddress(href);
  await page.goto(address, { waitUntil: 'load', timeout: WAIT });
  const zoom = () => page.frames().find(frame => frame.url().startsWith('https://applications.zoom.us/'));
  for (let tries = 0; !zoom() && tries < 30; tries += 1) await page.waitForTimeout(1000);
  if (!zoom()) throw new XsiteError('NO_ZOOM', 'The Zoom page did not open.');
  const frame = zoom();
  await frame.getByText('Cloud Recordings').first().click({ timeout: WAIT });
  await frame.locator('.ant-tabs-tabpane-active tbody tr').first().waitFor({ timeout: WAIT });
  await page.waitForTimeout(3000); // "No data" shows before the list has arrived.
  return { frame, address };
}

async function* rowsOf(page, frame) {
  const pane = '.ant-tabs-tabpane-active';
  for (let number = 1; number <= PAGES; number += 1) {
    const rows = frame.locator(`${pane} tbody tr:not(.ant-table-placeholder):not(.ant-table-measure-row)`);
    const count = await rows.count();
    for (let i = 0; i < count; i += 1) {
      const row = rows.nth(i);
      yield { ...describeRow(await row.locator('td').allInnerTexts()), row };
    }
    const next = frame.locator(`${pane} .ant-pagination-next:not(.ant-pagination-disabled)`).first();
    if (!await next.count()) return;
    await next.click();
    await page.waitForTimeout(3000);
  }
}

// A recording has several play tiles, one a file, and the first can be the sound alone. The one named "Recording"
// has the picture and Zoom's transcript beside it.
async function playTile(frame) {
  await frame.locator('[data-icon=play-circle]').first().waitFor({ state: 'attached', timeout: WAIT });
  const video = frame.locator('[aria-label^="play Recording"] [data-icon=play-circle]').first();
  return await video.count() ? video : frame.locator('[data-icon=play-circle]').first();
}

const zoomFrame = page => page.frames().find(found => found.url().startsWith('https://applications.zoom.us/'));

// From the list to one recording's page, and its passcode through Zoom's own copy button.
async function copyPasscode(page, ou, id, at) {
  at.step = 'list';
  const { frame } = await openList(page, ou) ?? {};
  let row;
  if (frame) for await (const entry of rowsOf(page, frame)) if (entry.id === id) { row = entry.row; break; }
  if (!row) throw new XsiteError('NO_SUCH_RECORDING', 'Zoom no longer lists that recording.');
  at.step = 'recording';
  await row.locator('span').first().click();

  // The first click on a tile reloads the page with a passcode row; the next one opens the player.
  await (await playTile(zoomFrame(page))).click({ force: true, timeout: WAIT });
  at.step = 'passcode';
  await zoomFrame(page).locator('[aria-label="Copy Passcode To Clipboard"]').first().click({ timeout: WAIT });
  const passcode = await zoomFrame(page).evaluate(() => navigator.clipboard.readText());
  await zoomFrame(page).evaluate(() => navigator.clipboard.writeText(''));
  if (!passcode) throw new XsiteError('NO_PASSCODE', 'Could not copy the passcode from the recording page.');
  return passcode;
}

// Runs `task` on the player that the recording's tile opens, once it is sure that this is Zoom.
async function inPlayer(page, at, task) {
  at.step = 'player';
  const popup = page.context().waitForEvent('page', { timeout: WAIT });
  popup.catch(() => {}); // If the click fails, nothing else would be waiting for this.
  await (await playTile(zoomFrame(page))).click({ force: true });
  const player = await popup;
  try {
    await player.waitForURL(/zoom\.us/, { timeout: WAIT });
    playerLink(player.url()); // Before the passcode goes anywhere: this has to be Zoom.
    return await task(player);
  } finally {
    await player.close().catch(() => {});
  }
}

// From the list to one recording's player, then its files. An error says at which step it happened, as one of the
// fixed words below, since its own text can hold a passcode or a link.
async function fetchOne(page, ou, id, options) {
  const at = {};
  let link;
  try {
    const passcode = await copyPasscode(page, ou, id, at);
    return await inPlayer(page, at, async player => {
      at.step = 'files';
      try {
        const saved = await saveFromPlayer(player, passcode, options);
        return { link: playerLink(player.url()), ...saved };
      } finally {
        // Read last: Zoom opens on a passcode page and moves to the recording's own address after it.
        link = playerLink(player.url());
      }
    });
  } catch (error) {
    error.step = at.step;
    if (link) error.link = link;
    throw error;
  }
}

// One recording's watch link and passcode, for the user to watch it. Nothing is written anywhere. The player is
// opened only where no link is known yet, and one that does not open leaves the passcode without a link.
export async function lookUpPasscode(page, ou, id, { link } = {}) {
  const at = {};
  try {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const passcode = await copyPasscode(page, ou, id, at);
    link ??= await inPlayer(page, at, async player => {
      await enterPlayer(player, passcode);
      return playerLink(player.url());
    }).catch(() => undefined);
    return { passcode, link };
  } catch (error) {
    if (error instanceof XsiteError) throw error;
    // The browser's own text is not passed on, since it can hold the passcode.
    throw new XsiteError('ZOOM_FAILED', `Zoom did not give the passcode (stopped at: ${at.step}). Try again.`);
  }
}

// Why a fetch failed: the code of an error of ours, or the step it stopped at.
const reason = error => error instanceof XsiteError ? error.code : `AT_${(error.step ?? 'unknown').toUpperCase()}`;

export const zoomPages = {
  async list(page, ou) {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const opened = await openList(page, ou);
    if (!opened) return null;
    const rows = [];
    for await (const { row, ...entry } of rowsOf(page, opened.frame)) rows.push(entry);
    return { address: opened.address, rows };
  },
  // A player that did not open is tried once more from the start: Zoom does not always answer alike.
  fetch: (...all) => fetchOne(...all).catch(error => {
    if (error.code !== 'NO_PLAYER') throw error;
    return fetchOne(...all);
  }),
};

const due = (entry, now) => !entry.file && (!entry.state ||
  (entry.state === 'failed' ? entry.tries < TRIES : now - entry.checked >= AGAIN));

// Keeps the list of one module's recordings and fetches what is new: with `id` that one, otherwise the newest `max`
// that are due. Answers how it went, for the checkup. No error text from the pages is kept or passed on.
export async function fetchRecordings(page, ou, folder, { id, max = 3, video = false, deadline = Infinity,
  now = Date.now, pages = zoomPages } = {}) {
  const kept = await loadRecordings(folder);
  const listed = await pages.list(page, ou);
  if (!listed?.rows.length) {
    // A list that empties without an error is a problem for a week. After that it is taken as true.
    const had = Object.values(kept.items).some(entry => !entry.gone) && now() - kept.checked < AGAIN;
    return { state: had ? 'failed' : 'none', listed: 0, added: 0, unavailable: 0, failed: 0 };
  }
  const present = new Set(listed.rows.map(row => row.id));
  const items = { ...kept.items };
  for (const [key, entry] of Object.entries(items)) items[key] = { ...entry, gone: !present.has(key) };
  for (const row of listed.rows) items[row.id] = { ...items[row.id], ...row, gone: false };
  const index = { page: listed.address, checked: now(), items };
  const save = async () => {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await write(listFile(folder), JSON.stringify(index));
  };
  await save();

  if (id !== undefined && !present.has(id)) {
    throw new XsiteError('NO_SUCH_RECORDING', 'Zoom lists no recording with that id. List the recordings again.');
  }
  if (video && (await statfs(folder).then(disk => disk.bavail * disk.bsize)) < NEEDED) {
    throw new XsiteError('DISK_LOW', 'Less than 5 GB is free, so no video is saved.');
  }
  // An explicit request is tried whatever happened before, unless everything it asks for is here.
  const complete = async entry => entry.file && await found(join(folder, 'files', entry.file)) &&
    (!video || (await readdir(join(folder, 'recordings', entry.id)).catch(() => [])).length);
  const todo = id !== undefined ? (await complete(items[id]) ? [] : [id]) :
    listed.rows.filter(row => due(items[row.id], now())).sort((a, b) => b.date.localeCompare(a.date)).slice(0, max).map(row => row.id);
  const result = { state: 'ok', listed: listed.rows.length, added: 0, unavailable: 0, failed: 0 };

  for (const key of todo) {
    if (now() >= deadline) break;
    const entry = items[key];
    try {
      const got = await pages.fetch(page, ou, key, { draft: join(folder, '.zoom.part'),
        ...(video && { videos: join(folder, 'recordings', key) }) });
      if (got.link) entry.link = got.link;
      if (got.videos?.length) entry.videos = got.videos;
      if (got.transcript) {
        const text = got.transcript.toString('utf8');
        fromTranscript(text, 'The transcript from Zoom'); // Throws where there are no captions in it.
        // Its date and what kind of meeting it was, never its topic.
        const title = ['Zoom', entry.date.replace(':', ''), entry.label].filter(Boolean).join(' ');
        entry.file = (await addFile(folder, { title, type: '.vtt', bytes: got.transcript, now: now() })).file;
        entry.state = 'transcript';
        result.added += 1;
      } else {
        entry.state = 'no_transcript';
        result.unavailable += 1;
      }
      entry.tries = 0;
      delete entry.error;
    } catch (error) {
      if (error.link) entry.link = error.link;
      if (error.code === 'NO_DOWNLOAD') {
        entry.state = 'no_download';
        delete entry.error;
        result.unavailable += 1;
      } else {
        entry.state = 'failed';
        entry.error = reason(error);
        entry.tries = (entry.tries ?? 0) + 1;
        result.failed += 1;
      }
    }
    entry.checked = now();
    await rm(join(folder, '.zoom.part'), { force: true });
    await save();
  }
  return result;
}

const SAID = {
  no_download: 'Zoom offers no download (the host switched it off), so there is no transcript.',
  no_transcript: 'Zoom offered no transcript for it.',
  failed: 'Could not be fetched last time.',
};

// What is known of the recordings, for a model or a terminal. Reads only what is saved.
export async function describeRecordings(root = SNAPSHOT_DIR, only) {
  const folders = only ? [only] : (await readdir(root, { withFileTypes: true }).catch(() => []))
    .filter(entry => entry.isDirectory()).map(entry => join(root, entry.name)).sort();
  const parts = [];
  for (const folder of folders) {
    const { items, page, checked } = await loadRecordings(folder);
    const entries = Object.values(items).sort((a, b) => b.date.localeCompare(a.date));
    if (!entries.length) continue;
    parts.push([`## ${basename(folder).replace(/_\d+$/, '').replaceAll('-', ' ')}`,
      `Checked ${when(checked)}. Zoom page, after signing in to xSiTe: ${page}`,
      ...entries.map(entry => `- id ${entry.id} · ${entry.date || 'no date'}${entry.label ? ` · ${entry.label}` : ''} · ` +
        (entry.file ? `transcript: file "${entry.file}"` : SAID[entry.state] ?? 'Not fetched yet.') +
        (!entry.file && entry.state === 'failed' && entry.error ? ` (${entry.error})` : '') +
        (entry.videos ? ' Video saved.' : '') + (entry.gone ? ' No longer on Zoom.' : entry.link ? ` Watch: ${entry.link}` : ''))].join('\n'));
  }
  if (!parts.length) return 'No Zoom recordings are known yet. They are looked for at each refresh, or ask for one module.';
  return ['# Zoom recordings', ...parts].join('\n\n');
}
