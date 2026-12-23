// Saves a module's content files, skipping what is already there. Nothing existing is overwritten.
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { readJson } from './text.js';

export const MAX_BYTES = 100 * 1024 * 1024;
const MEDIA = new Set(['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm', 'mp3', 'm4a', 'wav']);

// Content types from the list are file extensions for files, and capitalised names for everything else.
export const wanted = item => typeof item.type === 'string' && /^[a-z0-9]+$/.test(item.type) && !MEDIA.has(item.type);

export const pageFile = (page, limit = MAX_BYTES) => async path => {
  const found = await page.evaluate(async ({ url, limit }) => {
    const stop = new AbortController();
    const response = await fetch(url, { signal: AbortSignal.any([stop.signal, AbortSignal.timeout(120_000)]) });
    const answer = { status: response.status, disposition: response.headers.get('content-disposition') };
    if (!response.ok || Number(response.headers.get('content-length')) > limit) {
      stop.abort();
      return { ...answer, tooBig: response.ok };
    }
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
      reader.onerror = () => reject(reader.error);
      response.blob().then(blob => reader.readAsDataURL(blob), reject);
    });
    return { ...answer, data };
  }, { url: path, limit }).catch(() => ({ status: 0 }));
  return { ...found, bytes: found.data === undefined ? null : Buffer.from(found.data, 'base64') };
};

// The server chooses the name, so it is reduced to a plain file name.
export function fileName(disposition, item) {
  let name = /filename\*=UTF-8''([^;]+)/i.exec(disposition ?? '')?.[1];
  try {
    name &&= decodeURIComponent(name);
  } catch {
    name = undefined;
  }
  name ||= /filename="?([^";]+)/i.exec(disposition ?? '')?.[1] || `${item.title}.${item.type}`;
  name = name.replace(/[\x00-\x1f/\\:]+/g, ' ').replace(/^[\s.]+/, '').trim();
  const end = extname(name).slice(0, 12);
  let start = name.slice(0, name.length - extname(name).length).slice(0, 120);
  while (Buffer.byteLength(start) > 200) start = start.slice(0, -1); // Linux counts bytes, 255 at most.
  return start + end || `file.${item.type}`;
}

const exists = file => stat(file).then(() => true, () => false);

// `taken` holds names that belong to files cleared to save space.
async function free(folder, name, taken) {
  const end = extname(name);
  let candidate = name;
  for (let count = 2; taken.has(candidate) || await exists(join(folder, candidate)); count += 1) {
    candidate = `${name.slice(0, name.length - end.length)} (${count})${end}`;
  }
  return candidate;
}

// `get(item)` answers as pageFile does. The record of what was saved is kept after every file.
// `restore` holds the ids of cleared files to fetch again. Other cleared files stay cleared unless they changed.
export async function saveFiles(folder, items, get, say = () => {}, restore = []) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const record = join(folder, '.saved.json');
  const saved = await readJson(record, {});
  const result = { added: 0, kept: 0, large: [], failed: [] };
  for (const item of items.filter(wanted)) {
    const before = saved[item.id];
    if (before && before.modified === item.modified &&
      (before.evicted ? !restore.includes(String(item.id)) : await exists(join(folder, before.name)))) {
      result.kept += 1;
      continue;
    }
    const { status, disposition, bytes, tooBig } = await get(item);
    if (tooBig) result.large.push(item.title);
    if (tooBig) continue;
    if (status !== 200 || !bytes) {
      result.failed.push(item.title);
      continue;
    }
    const taken = new Set(Object.values(saved).filter(entry => entry !== before).map(entry => entry.name));
    const given = fileName(disposition, item);
    let name = before?.evicted ? before.name : given;
    // The same bytes under that name are this file: the record of it was lost.
    const same = !taken.has(name) && (await readFile(join(folder, name)).catch(() => null))?.equals(bytes);
    if (!same) {
      name = await free(folder, name, taken);
      // Written aside, so being stopped halfway leaves no half file.
      const draft = join(folder, `.${item.id}.part`);
      await writeFile(draft, bytes, { mode: 0o600 });
      await rename(draft, join(folder, name));
    }
    const old = [...(before?.old ?? []), ...(before && before.name !== name ? [before.name] : [])];
    saved[item.id] = { name, modified: item.modified, ...(old.length && { old }) };
    await writeFile(`${record}.new`, JSON.stringify(saved), { mode: 0o600 });
    await rename(`${record}.new`, record);
    result.added += 1;
    say(name);
  }
  return result;
}
