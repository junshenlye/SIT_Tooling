// The text inside a downloaded file, so that a model can read it.
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { XsiteError } from './config.js';

export const PART = 30_000;
const MAX_BYTES = 100 * 1024 * 1024;
const PLAIN = new Set(['.txt', '.md', '.csv', '.json', '.py', '.js', '.java', '.c', '.h', '.cpp', '.sql', '.html',
  '.xml', '.yml', '.yaml', '.sh', '.ipynb']);

// What is on disk, and what was cleared to save space and can be fetched again.
export async function listFiles(folder) {
  const here = await readdir(join(folder, 'files')).catch(() => []);
  const saved = await readFile(join(folder, 'files', '.saved.json'), 'utf8').then(JSON.parse, () => ({}));
  const cleared = Object.values(saved).filter(entry => entry.evicted).map(entry => entry.name);
  return [...new Set([...here, ...cleared])].filter(name => !name.startsWith('.')).sort();
}

// Only a name that is in the list is opened, so a path cannot reach anything else.
export async function filePath(folder, name) {
  const all = await listFiles(folder);
  const wanted = String(name ?? '').toLowerCase();
  const exact = all.filter(entry => entry.toLowerCase() === wanted);
  const found = exact.length ? exact : all.filter(entry => wanted && entry.toLowerCase().includes(wanted));
  if (found.length !== 1) {
    throw new XsiteError(found.length ? 'SEVERAL_FILES' : 'NO_SUCH_FILE',
      `${found.length ? 'Several files match' : 'No file matches'}. Files: ${(found.length ? found : all).join(', ') || 'none downloaded'}`);
  }
  return { name: found[0], path: join(folder, 'files', found[0]) };
}

const xml = value => value.replace(/<\/(w:p|a:p)>/g, '\n').replace(/<w:tab\b[^>]*\/>/g, '\t')
  .replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();

async function extract(name, bytes) {
  const type = extname(name).toLowerCase();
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

export async function readText(folder, wanted, offset = 0) {
  const { name, path } = await filePath(folder, wanted);
  if ((await stat(path)).size > MAX_BYTES) throw new XsiteError('UNREADABLE_FILE', 'That file is too large to read.');
  let text;
  try {
    text = await extract(name, await readFile(path));
  } catch (error) {
    if (error instanceof XsiteError) throw error;
    throw new XsiteError('UNREADABLE_FILE', `${name} could not be read. It may be damaged or protected.`);
  }
  const part = text.slice(offset, offset + PART);
  const left = text.length - offset - part.length;
  return `# ${name}\n\n${part || 'No text found: it may be scanned pictures.'}` +
    (left > 0 ? `\n\n[${left} characters more: ask again with offset ${offset + PART}]` : '');
}
