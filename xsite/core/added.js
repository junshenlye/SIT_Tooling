// Files that the owner sends, such as lecture transcripts. They lie beside the files from xSiTe, with a list of their
// own: xSiTe does not have them, so the cleanup must leave them alone and only these can be taken back.
import { createHash } from 'node:crypto';
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { XsiteError } from './config.js';
import { fileName } from './download.js';
import { listFiles } from './files.js';
import { FILLER, SAME, UNITS } from './find.js';
import { readJson, write } from './text.js';
import { fromTranscript } from './transcript.js';

export const MAX_ADDED = 5 * 1024 * 1024; // Three hours of captions are under 1 MB.
const TYPES = new Set(['.vtt', '.srt', '.txt']);
export const typeOf = name => {
  const type = extname(String(name ?? '')).toLowerCase();
  if (!TYPES.has(type)) throw new XsiteError('WRONG_FILE', 'Send a transcript: a .vtt, .srt or .txt file.');
  return type;
};
export const tooLarge = () => new XsiteError('TOO_LARGE', 'That file is too large for a transcript: 5 MB at most.');

// The bytes of a transcript that can be read, or an error that says what is wrong.
export function checked(name, data) {
  const type = typeOf(name);
  const bytes = Buffer.from(typeof data === 'string' ? data : '', 'base64');
  if (bytes.length > MAX_ADDED) throw tooLarge();
  let text = '';
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch { /* reported below */ }
  if (!text || /[\x00-\x08\x0e-\x1f]/.test(text)) throw new XsiteError('WRONG_FILE', 'That file is not text (UTF-8), whatever its name says.');
  fromTranscript(text, `The ${type} file`);
  return bytes;
}

const lower = text => text.toLowerCase();
const partsOf = text => lower(text).match(/\p{L}+|\d+/gu) ?? [];
function inLabel(word, label) {
  const names = lower(label).split(/[^\p{L}\p{N}]+/u);
  return word.length >= 3 && (names.includes(word) || partsOf(label).includes(word) || (word.length >= 4 && names.some(name => name.startsWith(word))));
}

// "1103 week 5 lecture" as { module, title }. `module` is null when it is not clear, and `likely` holds those it could be.
// `modules` is [{ module, label, current }].
export function sortOut(caption, modules, chosen) {
  const said = String(caption ?? '').match(/[\p{L}\p{N}'’]+/gu) ?? [];
  const codes = said.map(word => /^\p{L}*(\d{4})$/u.exec(word)?.[1]).filter(code => code && !code.startsWith('20'));
  const hits = modules.filter(({ label }) => codes.every(code => partsOf(label).includes(code)))
    .map(entry => ({ entry, count: said.filter(word => !UNITS.includes(lower(word)) && inLabel(lower(word), entry.label)).length }));
  const most = Math.max(1, ...hits.map(({ count }) => count));
  const best = hits.filter(({ count }) => count === most).map(({ entry }) => entry);
  const now = best.filter(({ current }) => current);
  const likely = now.length ? now : best;
  const found = modules.find(({ module }) => module === chosen) ?? (likely.length === 1 ? likely[0] : null);
  const words = said.filter((word, i) => !(found && inLabel(lower(word), found.label) && !(UNITS.includes(lower(word)) && /^\d/.test(said[i + 1] ?? ''))))
    .flatMap(word => word.match(/[\p{L}'’]+|\d+/gu) ?? []).map(word => /^\d/.test(word) ? word.replace(/^0+(?=\d)/, '') : SAME[lower(word)] ?? word)
    .filter(word => /[\p{L}\d]/u.test(word) && !FILLER.has(lower(word)) && !/^transcripts?$/i.test(word))
    .map(word => word.replace(/^['’]+/, '')).map(word => word[0].toUpperCase() + word.slice(1));
  let title = words.join(' ');
  while (Buffer.byteLength(title) > 100) title = Array.from(title).slice(0, -1).join('');
  return { module: found?.module ?? null, title: title.trim(), likely };
}

// The file's own name often has a person's in it, such as "... Personal Meeting Room": only the week, the kind and the date.
export const withoutNames = title => title.split(' ').filter(word => UNITS.includes(lower(word)) || /^(\d{1,2}|20\d{6})$/.test(word)).join(' ');

const listOf = folder => join(folder, 'files', '.added.json');
// { name: { hash, at } }. Not treated as empty when it is damaged: the cleanup would then not know what to keep.
export async function added(folder) {
  try {
    return JSON.parse(await readFile(listOf(folder), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new XsiteError('BAD_LIST', 'The list of files you added cannot be read.');
  }
}

const hashOf = bytes => createHash('sha256').update(bytes).digest('hex');
// One change at a time, so two cannot overwrite each other.
let queue = Promise.resolve();
const inTurn = task => {
  const result = queue.then(task);
  queue = result.catch(() => {});
  return result;
};

export const addFile = (folder, { title, type, bytes, now = Date.now() }) => inTurn(async () => {
  const files = join(folder, 'files');
  await mkdir(files, { recursive: true, mode: 0o700 });
  const list = await added(folder);
  const names = await listFiles(folder);
  for (const name of names.filter(name => TYPES.has(extname(name).toLowerCase()))) {
    if ((await readFile(join(files, name)).catch(() => null))?.equals(bytes)) return { state: 'same', file: name };
  }
  const first = fileName(null, { title: `${title || 'Lecture'} transcript`, type: type.slice(1) });
  const draft = join(files, '.added.part');
  await writeFile(draft, bytes, { mode: 0o600 });
  try {
    for (let count = 1; ; count += 1) {
      const name = count === 1 ? first : `${first.slice(0, -type.length)} (${count})${type}`;
      if (names.some(other => lower(other) === lower(name))) continue;
      // A link fails when the name is taken, so nothing is ever replaced.
      const free = await link(draft, join(files, name)).then(() => true, error => {
        if (error.code !== 'EEXIST') throw error;
      });
      if (!free) continue;
      await write(listOf(folder), JSON.stringify({ ...list, [name]: { hash: hashOf(bytes), at: now } }));
      return { state: 'added', file: name };
    }
  } finally {
    await rm(draft, { force: true });
  }
});

// Takes back a file that was added here, and its text. Not one that has changed, or that xSiTe has too by now.
export const dropFile = (folder, name) => inTurn(async () => {
  const files = join(folder, 'files');
  const list = await added(folder);
  const entry = Object.hasOwn(list, String(name)) ? list[name] : null;
  const bytes = entry && await readFile(join(files, name)).catch(() => null);
  const saved = Object.values(await readJson(join(files, '.saved.json'), {}));
  if (!bytes || hashOf(bytes) !== entry.hash || saved.some(other => other.name === name)) {
    throw new XsiteError('NOT_ADDED', 'Only a file that you sent, and that is unchanged, can be removed.');
  }
  await rm(join(files, name));
  await rm(join(files, '.text', `${name}.json`), { force: true });
  delete list[name];
  await write(listOf(folder), JSON.stringify(list));
  return { state: 'removed', file: name };
});
