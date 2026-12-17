// Saves a module's content files, skipping what is already there. Nothing existing is overwritten.
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

export const MAX_BYTES = 100 * 1024 * 1024;
const MEDIA = new Set(['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm', 'mp3', 'm4a', 'wav']);

// Content types from the list are file extensions for files, and capitalised names for everything else.
export const wanted = item => /^[a-z0-9]+$/.test(item.type) && !MEDIA.has(item.type);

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
  return name.slice(0, name.length - extname(name).length).slice(0, 120) + end || `file.${item.type}`;
}

const exists = file => stat(file).then(() => true, () => false);

async function free(folder, name) {
  const end = extname(name);
  let candidate = name;
  for (let count = 2; await exists(join(folder, candidate)); count += 1) {
    candidate = `${name.slice(0, name.length - end.length)} (${count})${end}`;
  }
  return candidate;
}

// `get(item)` answers as pageFile does. The record of what was saved is kept after every file.
// `restore` holds the ids of cleared files to fetch again. Other cleared files stay cleared unless they changed.
export async function saveFiles(folder, items, get, say = () => {}, restore = []) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const record = join(folder, '.saved.json');
  const saved = await readFile(record, 'utf8').then(JSON.parse, () => ({}));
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
    const name = await free(folder, fileName(disposition, item));
    await writeFile(join(folder, name), bytes, { mode: 0o600, flag: 'wx' });
    const old = [...(before?.old ?? []), ...(before && before.name !== name ? [before.name] : [])];
    saved[item.id] = { name, modified: item.modified, ...(old.length && { old }) };
    await writeFile(`${record}.new`, JSON.stringify(saved), { mode: 0o600 });
    await rename(`${record}.new`, record);
    result.added += 1;
    say(name);
  }
  return result;
}
