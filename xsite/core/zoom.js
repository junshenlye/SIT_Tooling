// A module's Zoom cloud recordings, through the Zoom page inside xSiTe: what is listed, and for one of them its watch
// link and passcode. Nothing is downloaded, and nothing read here is saved or logged.
import { createHash } from 'node:crypto';
import { withoutNames } from './added.js';
import { ORIGIN, XsiteError } from './config.js';

const WAIT = 30_000;
const LINK_WAIT = 10_000; // A module without Zoom has no link, and that is no error.
const PAGES = 10; // Of the list of recordings.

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

// The recording's own address, without what follows "?". Zoom opens on a passcode page that names it.
export function playerLink(address) {
  const url = new URL(address);
  const zoom = url.protocol === 'https:' && (url.hostname === 'zoom.us' || url.hostname.endsWith('.zoom.us'));
  if (!zoom) throw new XsiteError('UNEXPECTED_PAGE', 'The player did not open on zoom.us.');
  if (/^\/rec\/(play|share)\//.test(url.pathname)) return url.origin + url.pathname;
  const named = url.searchParams.get('originRequestUrl');
  return named ? playerLink(new URL(named, url.origin).href) : undefined;
}

// The module's Zoom page with its cloud recordings, or null if the module has no Zoom link.
async function openList(page, ou) {
  await page.goto(`${ORIGIN}/d2l/home/${ou}`, { waitUntil: 'load', timeout: WAIT });
  const href = await page.locator('a', { hasText: 'Zoom Meeting' }).first().getAttribute('href', { timeout: LINK_WAIT })
    .catch(() => null);
  if (!href) return null;
  const address = zoomAddress(href);
  await page.goto(address, { waitUntil: 'load', timeout: WAIT });
  const zoom = () => zoomFrame(page);
  for (let tries = 0; !zoom() && tries < 30; tries += 1) await page.waitForTimeout(1000);
  if (!zoom()) throw new XsiteError('NO_ZOOM', 'The Zoom page did not open.');
  const frame = zoom();
  await frame.getByText('Cloud Recordings').first().click({ timeout: WAIT });
  await frame.locator('.ant-tabs-tabpane-active tbody tr').first().waitFor({ timeout: WAIT });
  await page.waitForTimeout(3000); // "No data" shows before the list has arrived.
  return { frame, address };
}

const zoomFrame = page => page.frames().find(found => found.url().startsWith('https://applications.zoom.us/'));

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

// What Zoom lists for a module now, newest first, or null if the module has no Zoom link.
export async function listRecordings(page, ou) {
  const opened = await openList(page, ou);
  if (!opened) return null;
  const rows = [];
  for await (const { row, ...entry } of rowsOf(page, opened.frame)) rows.push(entry);
  return rows.sort((a, b) => b.date.localeCompare(a.date));
}

// A recording has several play tiles, one a file. The one named "Recording" is the one with the picture.
async function playTile(frame) {
  await frame.locator('[data-icon=play-circle]').first().waitFor({ state: 'attached', timeout: WAIT });
  const video = frame.locator('[aria-label^="play Recording"] [data-icon=play-circle]').first();
  return await video.count() ? video : frame.locator('[data-icon=play-circle]').first();
}

// The address of the player that the recording's tile opens. Nothing is entered into it.
async function watchAddress(page) {
  const popup = page.context().waitForEvent('page', { timeout: WAIT });
  popup.catch(() => {}); // If the click fails, nothing else would be waiting for this.
  await (await playTile(zoomFrame(page))).click({ force: true });
  const player = await popup;
  try {
    await player.waitForURL(/zoom\.us/, { timeout: WAIT });
    return playerLink(player.url());
  } finally {
    await player.close().catch(() => {});
  }
}

// One recording's date, passcode (through Zoom's own copy button) and watch link, for the user to watch it. Where no
// link can be read, the module's Zoom page stands in for it.
export async function watchRecording(page, ou, id) {
  let step = 'list';
  try {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const opened = await openList(page, ou);
    let found;
    if (opened) for await (const entry of rowsOf(page, opened.frame)) if (entry.id === id) { found = entry; break; }
    if (!found) {
      throw new XsiteError('NO_SUCH_RECORDING', 'Zoom lists no recording with that id. List the recordings again.');
    }
    step = 'recording';
    await found.row.locator('span').first().click();
    // The first click on a tile reloads the page with a passcode row; the next one opens the player.
    await (await playTile(zoomFrame(page))).click({ force: true, timeout: WAIT });
    step = 'passcode';
    await zoomFrame(page).locator('[aria-label="Copy Passcode To Clipboard"]').first().click({ timeout: WAIT });
    const passcode = await zoomFrame(page).evaluate(() => navigator.clipboard.readText());
    await zoomFrame(page).evaluate(() => navigator.clipboard.writeText(''));
    if (!passcode) throw new XsiteError('NO_PASSCODE', 'Could not copy the passcode from the recording page.');
    const link = await watchAddress(page).catch(() => undefined);
    return { date: found.date, passcode, ...(link ? { link } : { zoomPage: opened.address }) };
  } catch (error) {
    if (error instanceof XsiteError) throw error;
    // The browser's own text is not passed on, since it can hold the passcode.
    throw new XsiteError('ZOOM_FAILED', `Zoom did not give the recording (stopped at: ${step}). Try again.`);
  }
}
