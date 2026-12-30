// Does it still work? After each refresh this tries what a person would do and compares with the time before.
// xSiTe can change without an error, so a count that suddenly collapses is a problem.
import { mkdir, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { SNAPSHOT_DIR } from './config.js';
import { decay } from './finding.js';
import { listFiles, pagesOf } from './files.js';
import { search } from './search.js';
import { line, readJson, when, write } from './text.js';

const STALE = 36 * 3_600_000; // It refreshes every day, so this means one was missed.
const WEEK = 7 * 86_400_000;
const DAY = 86_400_000; // Older than this, it is read again without being asked.
const ENOUGH = 3; // A list this long does not empty itself in a day.
const file = root => join(root, '.health.json');
export const loadHealth = (root = SNAPSHOT_DIR) => readJson(file(root));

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

// What there is of everything that matters, as numbers. If xSiTe renames a field, its number collapses.
function measure(data, forums, files) {
  const { announcements, grades, assignments, quizzes, content } = data.sections;
  const of = section => section?.items ?? [];
  const all = [announcements, grades, assignments, quizzes, content].flatMap(of);
  const posts = (forums?.topics ?? []).flatMap(topic => topic.posts);
  return {
    announcements: of(announcements).length, grades: of(grades).length, assignments: of(assignments).length,
    quizzes: of(quizzes).length, content: of(content).length, 'forum posts': posts.length,
    ...(files && { files: files.searchable + files.scanned.length + files.broken.length + files.cleared.length }),
    // Each of these is a part of the ones above, and is looked at only when those are fine.
    titles: all.filter(item => line(item.title)).length,
    'due dates': [...of(assignments), ...of(quizzes)].filter(item => item.due).length,
    'announcement texts': of(announcements).filter(item => item.body).length,
    'content types': of(content).filter(item => item.type).length,
    'forum texts': posts.filter(post => post.text).length,
  };
}
const DETAILS = new Set(['titles', 'due dates', 'announcement texts', 'content types', 'forum texts']);
const collapsed = (had, has) => (had >= ENOUGH && has === 0) || (had >= 5 && has < had * 0.6);

// `modules` is how many xSiTe listed this time.
export async function checkup({ root = SNAPSHOT_DIR, modules, downloads = [], failedForums = [], prepared = new Map(), recordings = [], finding, now = Date.now() }) {
  const before = await loadHealth(root);
  const folders = (await readdir(root, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory())
    .map(entry => join(root, entry.name));
  const read = (await Promise.all(folders.map(async folder => ({ folder, data: await readJson(join(folder, 'data.json')) }))))
    .filter(({ data }) => data?.sections);
  const newest = Math.max(...read.map(({ data }) => data.taken));
  const current = modules === 0 ? [] : read.filter(({ data }) => data.taken === newest); // Closed ones keep their last reading.

  const problems = [];
  const counts = {};
  const total = { modules: current.length, files: 0, searchable: 0, scanned: 0, large: 0 };
  if (!current.length) problems.push('xSiTe listed no modules. Nothing new can be read.');
  else if (before?.total?.modules && current.length < before.total.modules * 0.7) {
    problems.push(`Only ${current.length} modules were found; last time there were ${before.total.modules}.`);
  }
  for (const { folder, data } of current) {
    const name = line(data.name);
    for (const [part, { state }] of Object.entries(data.sections)) {
      if (state === 'failed' || state === 'stale') problems.push(`${name}: ${part} could not be read.`);
    }
    const forums = await readJson(join(folder, 'forums.json'));
    const unread = (forums?.topics ?? []).filter(topic => ['failed', 'stale'].includes(topic.state)).length;
    if (unread) problems.push(`${name}: ${unread} forum topics could not be read.`);

    const files = prepared.get(folder);
    counts[data.id] = {};
    let fine = true;
    for (const [what, has] of Object.entries(measure(data, forums, files))) {
      const old = before?.counts?.[data.id]?.[what];
      // Compared with the full count for a week. After that it is taken as true: a lecturer cleared it.
      if (old && collapsed(old.n, has) && now - (old.since ?? now) < WEEK) {
        counts[data.id][what] = { n: old.n, since: old.since ?? now };
        if (DETAILS.has(what) ? fine : true) {
          problems.push(`${name}: ${what} went from ${old.n} to ${has}. xSiTe may have changed, or someone removed them.`);
        }
        if (!DETAILS.has(what)) fine = false;
      } else counts[data.id][what] = { n: has };
    }
    if (files) {
      total.files += counts[data.id].files.n;
      total.searchable += files.searchable;
      total.scanned += files.scanned.length;
      for (const broken of files.broken) problems.push(`${name}: "${broken}" cannot be opened.`);
      if (files.cleared.length) problems.push(`${name}: ${files.cleared.length} cleared files could not be fetched again.`);
      if (!await findsItself(folder, root)) problems.push(`${name}: search does not find what is in its files.`);
    }
  }
  for (const name of failedForums) problems.push(`${line(name)}: forums could not be read.`);
  for (const { name, state, failed = [], large = [] } of downloads) {
    total.large += large.length;
    if (state !== 'ok' && state !== 'unavailable') problems.push(`${line(name)}: files could not be listed.`);
    if (failed.length) problems.push(`${line(name)}: ${failed.length} files did not download: ${failed.slice(0, 3).map(line).join(', ')}.`);
  }
  for (const { name, state, failed } of recordings) {
    if (state === 'failed') problems.push(`${line(name)}: Zoom recordings could not be listed.`);
    if (failed) problems.push(`${line(name)}: ${failed} Zoom recordings could not be fetched.`);
  }
  const worse = finding && decay(finding, before?.finding?.best, now);
  if (worse) problems.push(...worse.problems);
  // What the owner has heard about stays known until it is solved, whoever asked for the refresh.
  const told = (before?.told ?? []).filter(problem => problems.includes(problem));
  await mkdir(root, { recursive: true, mode: 0o700 });
  await write(file(root), JSON.stringify(current.length ? { at: now, good: now, problems, counts, total, told,
    ...(finding && { finding: { ...finding, best: worse.best } }) } :
    { ...before, at: now, problems, told }));
  return { problems, fresh: problems.filter(problem => !told.includes(problem)) };
}

export async function markTold(problems, root = SNAPSHOT_DIR) {
  const health = await loadHealth(root);
  if (health) await write(file(root), JSON.stringify({ ...health, told: [...new Set([...health.told ?? [], ...problems])] }));
}

// When xSiTe was last read. The lists themselves say so when the checkup cannot, or when the clock was wrong.
async function lastRead(root, now) {
  const good = (await loadHealth(root))?.good;
  if (good && good <= now + 3_600_000) return good;
  const folders = await readdir(root).catch(() => []);
  const taken = (await Promise.all(folders.map(name => readJson(join(root, name, 'data.json')))))
    .map(data => data?.taken).filter(at => at <= now + 3_600_000);
  return taken.length ? Math.max(...taken) : null;
}

// A refresh that did not finish. What was known before stays.
export async function failedRefresh(message, root = SNAPSHOT_DIR, now = Date.now()) {
  const before = await loadHealth(root) ?? {};
  await write(file(root), JSON.stringify({ ...before, at: now, failure: message })).catch(() => {});
}

// Whether the last good reading is over a day old, or there is none.
export async function readingDue(root = SNAPSHOT_DIR, now = Date.now()) {
  const at = await lastRead(root, now);
  return !at || now - at > DAY;
}

// One warning line for answers made from an old reading, or ''. `reading`: a new one is under way.
export async function staleness(root = SNAPSHOT_DIR, now = Date.now(), reading = false) {
  const at = await lastRead(root, now);
  if (!at || now - at <= (reading ? DAY : STALE)) return '';
  return `NOTE: xSiTe was last read ${when(at)}. ` + (reading ?
    'It is being read now, which takes some minutes; this answer is from the earlier reading. No need to refresh.' :
    'This may be out of date: tell the user.') + '\n\n';
}

export async function healthReport(root = SNAPSHOT_DIR, now = Date.now()) {
  const health = await loadHealth(root);
  if (!health) return 'No checkup yet: it runs at the end of each refresh.';
  const { good, total, failure, problems = [], finding } = health;
  const nothing = (await readJson(join(root, '.searches.json')))?.nothing ?? [];
  const old = good && now - good > STALE;
  const ok = good && !failure && !old && !problems.length;
  return [
    ok ? 'Working.' : failure ? `The last refresh failed: ${failure}` : old ? 'Out of date: no refresh for over a day.' :
      `Working, with ${problems.length} problem${problems.length === 1 ? '' : 's'}.`,
    good ? `Last full reading: ${when(good)}.` : 'There has been no full reading yet.',
    ...(total ? [`${total.modules} modules, ${total.searchable} of ${total.files} files searchable` +
      `${total.scanned ? ` (${total.scanned} are pictures without text)` : ''}` +
      `${total.large ? `, ${total.large} over 100 MB not saved` : ''}.`] : []),
    ...(finding ? [`Finding files: ${Math.round(finding.score * 100)}% of ${finding.tried} test searches work` +
      `${finding.own ? `, and ${finding.own - finding.lost.length} of ${finding.own} of your own` : ''}.`] : []),
    ...(nothing.length ? [`Found nothing lately: ${nothing.slice(0, 5).map(({ query }) => `"${line(query)}"`).join(', ')}.`] : []),
    ...problems.map(problem => `- ${problem}`),
  ].join('\n');
}
