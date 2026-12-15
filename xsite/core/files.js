// The text inside a downloaded file, so that a model can read it.
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { XsiteError } from './config.js';
import { plain, write } from './text.js';

export const PART = 8_000; // What one opening returns, so a long file does not fill a model's context.
const MAX_BYTES = 100 * 1024 * 1024;
const PLAIN = new Set(['.txt', '.md', '.csv', '.json', '.py', '.js', '.java', '.c', '.h', '.cpp', '.sql',
  '.xml', '.yml', '.yaml', '.sh', '.ipynb']);

export const listFiles = async folder => (await readdir(join(folder, 'files')).catch(() => []))
  .filter(name => !name.startsWith('.')).sort();

const xml = value => value.replace(/<\/(w:p|a:p)>/g, '\n').replace(/<w:tab\b[^>]*\/>/g, '\t')
  .replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();

async function extract(name, bytes) {
  const type = extname(name).toLowerCase();
  if (type === '.html' || type === '.htm') return plain({ Html: bytes.toString('utf8') });
  if (PLAIN.has(type)) return bytes.toString('utf8');
  if (type === '.pdf') {
    const { extractText } = await import('unpdf');
    const { text } = await extractText(new Uint8Array(bytes), { mergePages: false });
    return text.map((page, i) => `--- page ${i + 1} ---\n${page}`).join('\n\n');
  }
  const { strFromU8, unzipSync } = await import('fflate');
  if (type === '.docx') {
    const part = unzipSync(bytes, { filter: file => file.name === 'word/document.xml' })['word/document.xml'];
    return part ? xml(strFromU8(part)) : '';
  }
  if (type === '.pptx') {
    const slides = unzipSync(bytes, { filter: file => /^ppt\/slides\/slide\d+\.xml$/.test(file.name) });
    const number = path => Number(/\d+/.exec(path.split('/').at(-1))[0]);
    return Object.keys(slides).sort((a, b) => number(a) - number(b))
      .map(path => `--- slide ${number(path)} ---\n${xml(strFromU8(slides[path]))}`).join('\n\n');
  }
  if (type === '.zip') {
    const names = [];
    unzipSync(bytes, { filter: file => (names.push(file.name), false) });
    return `A zip holding:\n${names.join('\n')}`;
  }
  throw new XsiteError('UNREADABLE_FILE', `Text cannot be taken from a ${type || 'nameless'} file.`);
}

// The whole text of a file, worked out once and kept beside it.
export async function textOf(folder, name) {
  const source = join(folder, 'files', name);
  const kept = join(folder, 'files', '.text', `${name}.txt`);
  const info = await stat(source);
  const before = await stat(kept).catch(() => null);
  if (before && before.mtimeMs >= info.mtimeMs) return readFile(kept, 'utf8');
  if (info.size > MAX_BYTES) throw new XsiteError('UNREADABLE_FILE', 'That file is too large to read.');
  let text;
  try {
    text = await extract(name, await readFile(source));
  } catch (error) {
    if (error instanceof XsiteError) throw error;
    throw new XsiteError('UNREADABLE_FILE', `${name} could not be read. It may be damaged or protected.`);
  }
  await mkdir(join(folder, 'files', '.text'), { recursive: true, mode: 0o700 });
  await write(kept, text);
  return text;
}

// Pages or slides where the file has them, else pieces small enough to show one at a time.
export function pieces(text) {
  const parts = text.split(/^--- (page|slide) (\d+) ---$/m);
  if (parts.length > 1) {
    const found = [];
    for (let at = 1; at < parts.length; at += 3) {
      found.push({ kind: parts[at], number: Number(parts[at + 1]), text: parts[at + 2].trim() });
    }
    return found;
  }
  return (text.match(/[\s\S]{1,2000}(?=\n|$)|[\s\S]{1,2000}/g) ?? []).map((piece, at) =>
    ({ kind: 'part', number: at + 1, text: piece.trim() })).filter(piece => piece.text);
}
