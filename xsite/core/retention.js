// Downloaded files are a cache. One that has not been read for a while is deleted and fetched again when asked for.
// Only files this tool saved are touched, and the record of them stays, so they are still listed. A file that the owner
// added is never cleared: xSiTe may not have it.
import { rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { added } from './added.js';
import { readJson } from './text.js';

const DAY = 86_400_000;

export function keepDays(value = process.env.XSITE_KEEP_DAYS) {
  const days = Number(value);
  return Number.isFinite(days) && days > 0 ? days : null;
}

const load = files => readJson(join(files, '.saved.json'), {});

// `keep` holds the names of files saved on purpose, which are never cleared.
export async function evict(folder, days, now = Date.now(), keep = new Set()) {
  const files = join(folder, 'files');
  const saved = await load(files);
  const own = await added(folder);
  let removed = 0;
  let changed = false;
  const drop = async name => {
    const found = await stat(join(files, name)).catch(() => null);
    if (!found) return true;
    if (keep.has(name) || Object.hasOwn(own, name) || now - found.mtimeMs < days * DAY) return false;
    await rm(join(files, name));
    removed += 1;
    return true;
  };
  for (const entry of Object.values(saved)) {
    if (!entry.evicted && await drop(entry.name)) entry.evicted = changed = true;
    if (entry.old?.length) {
      const left = [];
      for (const name of entry.old) if (!await drop(name)) left.push(name);
      changed ||= left.length !== entry.old.length;
      entry.old = left;
    }
  }
  if (changed) {
    await writeFile(join(files, '.saved.json.new'), JSON.stringify(saved), { mode: 0o600 });
    await rename(join(files, '.saved.json.new'), join(files, '.saved.json'));
  }
  return removed;
}

// Which saved item a missing file belongs to, or null if the file is here.
export async function evictedId(folder, name) {
  const files = join(folder, 'files');
  if (await stat(join(files, name)).then(() => true, () => false)) return null;
  const found = Object.entries(await load(files)).find(([, entry]) => entry.name === name);
  return found ? found[0] : null;
}

// Reading a file starts its days again.
export const used = (path, now = new Date()) => utimes(path, now, now).catch(() => {});
