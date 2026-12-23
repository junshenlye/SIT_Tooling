// Does it still work? After each refresh this tries what a person would do and compares with the time before.
// xSiTe can change without an error, so a list that was full and is now empty counts as a problem.
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { SNAPSHOT_DIR } from './config.js';
import { listFiles, pagesOf } from './files.js';
import { search } from './search.js';
import { line, when, write } from './text.js';

const STALE = 36 * 3_600_000; // It refreshes every day, so this means one was missed.
const ENOUGH = 3; // A list this long does not empty itself in a day.
const file = root => join(root, '.health.json');
const json = path => readFile(path, 'utf8').then(JSON.parse, () => null);
export const loadHealth = (root = SNAPSHOT_DIR) => json(file(root));

// Takes the text out of every file, so all of it can be searched. Answers what could not be read.
export async function prepare(folder) {
  const found = { searchable: 0, scanned: [], broken: [], cleared: [] };
  for (const name of await listFiles(folder)) {
    try {
      const pages = await pagesOf(folder, name);
      if (pages.some(page => page.text.trim())) found.searchable += 1;
      else found.scanned.push(name);
    } catch (error) {
      if (error.code === 'NO_SUCH_FILE') found.cleared.push(name);
      else if (error.code !== 'UNSUPPORTED_FILE') found.broken.push(name);
    }
  }
  return found;
}

// Takes words from a page and searches for them: the same path a question takes.
async function findsItself(folder, root) {
  for (const name of await listFiles(folder)) {
    const pages = await pagesOf(folder, name).catch(() => []);
    for (const { text } of pages) {
      const words = [...new Set(text.toLowerCase().match(/[a-z]{5,14}/g) ?? [])].sort((a, b) => b.length - a.length).slice(0, 5);
      if (words.length < 5) continue;
      const answer = await search({ query: words.join(' '), module: basename(folder), limit: 20 }, root).catch(() => '');
      return answer.includes(`file "${name}"`);
    }
  }
  return true; // Nothing to try it on.
}

export async function checkup({ root = SNAPSHOT_DIR, downloads = [], failedForums = [], prepared = new Map(), now = Date.now() }) {
  const before = await loadHealth(root);
  const folders = (await readdir(root, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory())
    .map(entry => join(root, entry.name));
  const read = (await Promise.all(folders.map(async folder => ({ folder, data: await json(join(folder, 'data.json')) }))))
    .filter(({ data }) => data?.sections);
  const newest = Math.max(...read.map(({ data }) => data.taken));
  const current = read.filter(({ data }) => data.taken === newest); // Closed modules keep their last reading.

  const problems = [];
  const counts = {};
  const total = { modules: current.length, files: 0, searchable: 0, scanned: 0 };
  if (before?.total && current.length < before.total.modules / 2) {
    problems.push(`Only ${current.length} modules were found; last time there were ${before.total.modules}.`);
  }
  for (const { folder, data } of current) {
    const name = line(data.name);
    counts[data.id] = {};
    for (const [part, { state, items }] of Object.entries(data.sections)) {
      const had = before?.counts?.[data.id]?.[part] ?? 0;
      const emptied = items.length === 0 && had >= ENOUGH;
      // The old count is kept while a list is empty, so the problem does not disappear on the second day.
      counts[data.id][part] = emptied ? had : items.length;
      if (state === 'failed' || state === 'stale') problems.push(`${name}: ${part} could not be read.`);
      else if (emptied) problems.push(`${name}: ${part} is empty and had ${had} entries. xSiTe may have changed.`);
    }
    const files = prepared.get(folder);
    if (files) {
      total.files += files.searchable + files.scanned.length + files.broken.length + files.cleared.length;
      total.searchable += files.searchable;
      total.scanned += files.scanned.length;
      for (const broken of files.broken) problems.push(`${name}: "${broken}" cannot be opened.`);
      if (files.cleared.length) problems.push(`${name}: ${files.cleared.length} cleared files could not be fetched again.`);
      if (!await findsItself(folder, root)) problems.push(`${name}: search does not find what is in its files.`);
    }
  }
  for (const name of failedForums) problems.push(`${line(name)}: forums could not be read.`);
  for (const { name, state, failed = [] } of downloads) {
    if (state !== 'ok' && state !== 'unavailable') problems.push(`${line(name)}: files could not be listed.`);
    if (failed.length) problems.push(`${line(name)}: ${failed.length} files did not download: ${failed.slice(0, 3).map(line).join(', ')}.`);
  }
  await mkdir(root, { recursive: true, mode: 0o700 });
  const health = { at: now, good: now, problems, counts, total };
  await write(file(root), JSON.stringify(health));
  return { problems, fresh: problems.filter(problem => !before?.problems?.includes(problem)), total };
}

// A refresh that did not finish. What was known before stays.
export async function failedRefresh(message, root = SNAPSHOT_DIR, now = Date.now()) {
  const before = await loadHealth(root) ?? {};
  await write(file(root), JSON.stringify({ ...before, at: now, failure: message })).catch(() => {});
}

// One warning line for answers made from an old reading, or ''.
export async function staleness(root = SNAPSHOT_DIR, now = Date.now()) {
  const health = await loadHealth(root);
  return health?.good && now - health.good > STALE ?
    `NOTE: xSiTe was last read ${when(health.good)}. This may be out of date: tell the user.\n\n` : '';
}

export async function healthReport(root = SNAPSHOT_DIR, now = Date.now()) {
  const health = await loadHealth(root);
  if (!health) return 'No checkup yet: it runs at the end of each refresh.';
  const { good, total, failure, problems = [] } = health;
  const old = good && now - good > STALE;
  const ok = good && !failure && !old && !problems.length;
  return [
    ok ? 'Working.' : failure ? `The last refresh failed: ${failure}` : old ? 'Out of date: no refresh for over a day.' :
      `Working, with ${problems.length} problem${problems.length === 1 ? '' : 's'}.`,
    good ? `Last full reading: ${when(good)}.` : 'There has been no full reading yet.',
    ...(total ? [`${total.modules} modules, ${total.searchable} of ${total.files} files searchable` +
      `${total.scanned ? ` (${total.scanned} are pictures without text)` : ''}.`] : []),
    ...problems.map(problem => `- ${problem}`),
  ].join('\n');
}
