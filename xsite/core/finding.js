// Is finding files as good as it was? After each refresh it is tried with searches made from the files that are there,
// so the test grows with the modules, and with the owner's own: a tapped result says what the words meant.
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson, write } from './text.js';

const WEEK = 7 * 86_400_000;
export const PAGE = 8; // How many files one answer shows.
const SHORT = { week: 'wk', lecture: 'lec', tutorial: 'tut' };

// What a person might type for a file: with the number of its module, in short words, and with a letter missing.
export function searchesFor(title, module) {
  const words = title.replace(/ · [A-Z0-9]+$/, '').toLowerCase().match(/[a-z]+|\d+/g)?.slice(0, 6) ?? [];
  if (!words.length) return [];
  const code = /^[A-Z]{2,4}(\d{4})/.exec(module)?.[1];
  const long = words.findIndex(word => word.length > 5);
  const slip = long >= 0 && words.length > 1 ? [words.with(long, words[long].slice(0, 2) + words[long].slice(3)).join(' ')] : [];
  return [...new Set([[code, ...words].filter(Boolean).join(' '), words.map(word => SHORT[word] ?? word).join(' '), ...slip])];
}

export function createSearchLog(root, now = Date.now) {
  const file = join(root, '.searches.json');
  const load = async () => ({ found: [], nothing: [], ...await readJson(file, {}) });
  let queue = Promise.resolve();
  const change = edit => (queue = queue.catch(() => {}).then(async () => {
    const log = await load();
    edit(log);
    await mkdir(root, { recursive: true, mode: 0o700 });
    await write(file, JSON.stringify(log));
  }));
  // Long numbers are left out: they could be a sign-in code or a student number.
  const keeps = query => query.length <= 100 && !/\d{5}/.test(query.replace(/\s/g, ''));
  return {
    load,
    change,
    // `place` is where the file stood among the answers of its module.
    found: async (query, module, name, place) => keeps(query) && change(log => {
      log.found = [{ query, module, file: name, place, at: now() },
        ...log.found.filter(entry => entry.query !== query || entry.module !== module || entry.file !== name)].slice(0, 200);
      log.nothing = log.nothing.filter(entry => entry.query !== query);
    }),
    nothing: async query => keeps(query) && change(log => {
      log.nothing = [{ query, at: now() }, ...log.nothing.filter(entry => entry.query !== query)].slice(0, 30);
    }),
  };
}

// `files` is every file as { module, file, title }. `rank(query, module)` answers the same, best first.
export async function checkFinding({ files, rank, log, now = Date.now() }) {
  const placeOf = (query, module, wanted) =>
    rank(query, module).findIndex(entry => entry.module === wanted.module && entry.file === wanted.file);
  let tried = 0;
  const missed = [];
  for (const wanted of files) {
    for (const query of searchesFor(wanted.title, wanted.module)) {
      tried += 1;
      const place = placeOf(query, undefined, wanted);
      if (place < 0 || place >= PAGE) missed.push({ query, file: wanted.file, module: wanted.module });
    }
    await new Promise(setImmediate); // Lets other questions through.
  }
  const lost = [];
  let own = 0;
  const there = new Map(files.map(entry => [`${entry.module}/${entry.file}`, entry]));
  await log.change(kept => {
    for (const entry of kept.found) {
      const wanted = there.get(`${entry.module}/${entry.file}`);
      if (!wanted) continue; // The file is gone, so there is nothing to find.
      own += 1;
      const place = placeOf(entry.query, entry.module, wanted);
      if (place >= 0 && place < Math.max(PAGE, entry.place + 1)) delete entry.lost;
      else {
        entry.lost ??= now;
        lost.push({ query: entry.query, title: wanted.title });
      }
    }
    kept.found = kept.found.filter(entry => !entry.lost || now - entry.lost < WEEK); // Said for a week, then dropped.
  });
  return { tried, score: tried ? 1 - missed.length / tried : 1, missed: missed.slice(0, 20), own, lost };
}

// Compared with the best so far, so that getting a little worse every day is noticed too. After a week the new level is
// taken as normal.
export function decay(finding, best, now) {
  const percent = score => `${Math.round(score * 100)}%`;
  const problems = finding.lost.map(({ query, title }) => `Your search "${query}" no longer finds ${title}.`);
  if (!best || finding.score > best.score - 0.05) {
    return { problems, best: best && best.score > finding.score ? { score: best.score } : { score: finding.score } };
  }
  const since = best.since ?? now;
  if (now - since >= WEEK) return { problems, best: { score: finding.score } };
  return { best: { score: best.score, since },
    problems: [...problems, `Finding files got worse: ${percent(finding.score)} of the test searches work, it was ${percent(best.score)}.`] };
}
