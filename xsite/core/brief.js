// What the morning message says: what is due in a week, and what was not there at the last one.
import { createHash } from 'node:crypto';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { outlook } from './agenda.js';
import { dayOf } from './dates.js';
import { wanted } from './download.js';
import { squash } from './sources.js';
import { line, readJson, write } from './text.js';

// Changes when the words do. Addresses are left out: xSiTe may write the same one differently.
const stampOf = item => createHash('sha256').update(squash(`${item.title}${String(item.body ?? '').replace(/https?:\S+/g, '')}`)).digest('hex').slice(0, 10);

export function createBrief(root, now = Date.now) {
  const file = join(root, '.brief.json');
  let pending; // What becomes known once the message was sent.
  async function store(state) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    await write(file, JSON.stringify(state));
  }

  return {
    // The parts of today's message, or null when it was sent already or there is nothing to say.
    async next() {
      const before = await readJson(file);
      const today = dayOf(now());
      if (before?.day === today) return null;
      const found = await outlook(root, now());
      const labels = new Map();
      const seen = structuredClone(before?.seen ?? {}); // Never forgets, so what disappears and returns is not new.
      const fresh = { news: [], files: [] };
      const folders = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
      for (const folder of folders) {
        const data = await readJson(join(root, folder, 'data.json'));
        if (new Date(data?.taken).getTime() !== found.taken) continue; // A closed module.
        labels.set(folder, /^[A-Z]{2,4}\d{4}[A-Z]?\b/.exec(folder)?.[0] ?? line(data.name));
        const items = name => data.sections?.[name]?.items ?? [];
        for (const [kind, list, stamp] of [['news', items('announcements'), stampOf], ['files', items('content').filter(wanted), item => item.modified ?? '']]) {
          const known = ((seen[folder] ??= {})[kind] ??= {});
          for (const item of list) {
            const mark = stamp(item);
            if (known[item.id] === mark) continue;
            fresh[kind].push({ label: labels.get(folder), title: line(item.title), ...(item.id in known && { changed: true }) });
            known[item.id] = mark;
          }
        }
      }
      // The first time there is nothing to compare with, so nothing is called new.
      if (!before) fresh.news = fresh.files = [];
      const counts = { undated: found.undated.length, unchecked: found.unchecked };
      const changed = Object.fromEntries(Object.entries(counts).filter(([name, count]) => count !== (before?.[name] ?? 0)));
      const state = { seen, ...counts };
      if (!found.week.length && !fresh.news.length && !fresh.files.length && !Object.keys(changed).length) {
        await store({ ...state, day: before?.day });
        return null;
      }
      pending = { key: `${today} ${found.taken}`, state: { ...state, day: today } };
      return { key: pending.key, taken: found.taken, days: found.days, gaps: found.gaps, damaged: found.damaged, week: found.week, ...fresh, ...changed };
    },
    // Known only once it was sent, so a message that was lost comes again.
    async sent(key) {
      if (pending?.key !== key) return;
      await store(pending.state);
      pending = undefined;
    },
  };
}
