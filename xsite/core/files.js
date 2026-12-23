// The text inside a downloaded file, so that a model can read it.
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { XsiteError } from './config.js';
import { fromHtml, line, readJson, write } from './text.js';
import { fromTranscript, isTranscript, OTHER } from './transcript.js';

export const PART = 30_000;
const MAX_BYTES = 100 * 1024 * 1024;
const PLAIN = new Set(['.txt', '.md', '.csv', '.json', '.py', '.js', '.java', '.c', '.h', '.cpp', '.sql', '.html',
  '.xml', '.yml', '.yaml', '.sh', '.ipynb']);

// What is on disk, and what was cleared to save space and can be fetched again.
export async function listFiles(folder) {
  const here = await readdir(join(folder, 'files')).catch(() => []);
  const saved = await readJson(join(folder, 'files', '.saved.json'), {});
  const cleared = Object.values(saved).filter(entry => entry.evicted).map(entry => entry.name);
  return [...new Set([...here, ...cleared])].filter(name => !name.startsWith('.')).sort();
}

const some = names => names.slice(0, 30).join(', ') + (names.length > 30 ? ` and ${names.length - 30} more` : '');

// Only a name that is in the list is opened, so a path cannot reach anything else.
export async function filePath(folder, name) {
  const all = await listFiles(folder);
  const wanted = String(name ?? '').toLowerCase();
  const exact = all.filter(entry => entry.toLowerCase() === wanted);
  const found = exact.length ? exact : all.filter(entry => wanted && entry.toLowerCase().includes(wanted));
  if (found.length !== 1) {
    throw new XsiteError(found.length ? 'SEVERAL_FILES' : 'NO_SUCH_FILE',
      `${found.length ? 'Several files match' : 'No file matches'}. Files: ${some(found.length ? found : all) || 'none downloaded'}`);
  }
  return { name: found[0], path: join(folder, 'files', found[0]) };
}

const xml = value => value.replace(/<\/(w:p|a:p)>/g, '\n').replace(/<w:tab\b[^>]*\/>/g, '\t')
  .replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();

async function extract(name, bytes) {
  const type = extname(name).toLowerCase();
  if (type === '.html' || type === '.htm') return fromHtml(bytes.toString('utf8'));
  if (isTranscript(name)) return fromTranscript(bytes.toString('utf8'), name);
  if (PLAIN.has(type)) return bytes.toString('utf8');
  if (type === '.pdf') {
    const { extractText, getDocumentProxy } = await import('unpdf');
    // Quiet: its warnings go to standard output, which is the line to the model over stdio.
    const { text } = await extractText(await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 }), { mergePages: false });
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
  throw new XsiteError('UNSUPPORTED_FILE', `Text cannot be taken from a ${type || 'nameless'} file.`);
}

// Taking the text out of a PDF is slow, so it is kept beside the files until the file changes.
async function textOf(folder, name, path) {
  const kept = join(folder, 'files', '.text', `${name}.json`);
  const nameless = isTranscript(name);
  let before = await readJson(kept);
  if (nameless && !before?.nameless) before = null; // Kept when names were not taken off yet.
  const found = await stat(path).catch(() => null);
  // Cleared to save space: its text is still here, so it can still be searched.
  if (!found && before) return before.text;
  if (!found) throw new XsiteError('NO_SUCH_FILE', `${name} is not on disk.`);
  const { size, mtimeMs } = found;
  if (size > MAX_BYTES) throw new XsiteError('UNREADABLE_FILE', 'That file is too large to read.');
  const stamp = `${size} ${mtimeMs}`;
  if (before?.stamp === stamp) return before.text;
  // Opening a file changes its date and not its content, so the content decides.
  const bytes = await readFile(path);
  const hash = createHash('sha256').update(bytes).digest('hex');
  let text = before?.hash === hash ? before.text : undefined;
  try {
    text ??= await extract(name, bytes);
  } catch (error) {
    if (error instanceof XsiteError) throw error;
    throw new XsiteError('UNREADABLE_FILE', `${name} could not be read. It may be damaged or protected.`);
  }
  // Only a saving of time: a full or read-only disk must not stop the reading.
  await mkdir(join(folder, 'files', '.text'), { recursive: true, mode: 0o700 })
    .then(() => write(kept, JSON.stringify({ stamp, hash, text, ...(nameless && { nameless }) }))).catch(() => {});
  return text;
}

// [{ label: 'page 3', number: 3, text }], or one part without a label for a file that has no pages.
// The pages of a transcript are its minutes: 'minute 72 (1:12:00)'.
function split(text) {
  const parts = text.split(/^--- ((?:page|slide|minute) (\d+)(?: \(\d+:\d\d:\d\d\))?) ---$/m);
  if (parts.length === 1) return [{ label: '', number: 1, text }];
  const pages = [];
  for (let i = 1; i < parts.length; i += 3) {
    pages.push({ label: parts[i], number: Number(parts[i + 1]), text: parts[i + 2].trim() });
  }
  return pages;
}

export const pagesOf = async (folder, name) => split(await textOf(folder, name, join(folder, 'files', name)));

function range(value) {
  const [, from, to = from] = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(value) ?? [];
  if (!from || Number(to) < Number(from)) throw new XsiteError('BAD_PAGES', 'Give pages like "4" or "4-7".');
  return [Number(from), Number(to)];
}

// The start of every page, to see what is where before reading.
export async function outline(folder, name) {
  const pages = await pagesOf(folder, name);
  if (!pages[0].label) throw new XsiteError('NO_PAGES', `${name} has no pages. Read it without an outline.`);
  const minutes = pages[0].label.startsWith('minute');
  return `# ${name}: ${minutes ? `minutes ${pages[0].number} to ${pages.at(-1).number}` : `${pages.length} pages`}\n\n` +
    pages.map(page => `${page.number}. ${line(page.text).slice(0, 80) || '(no text)'}`).join('\n');
}

export async function readText(folder, wanted, offset = 0, pages) {
  const { name, path } = await filePath(folder, wanted);
  let text = await textOf(folder, name, path);
  if (pages) {
    const [from, to] = range(pages);
    const all = split(text);
    if (!all[0].label) throw new XsiteError('NO_PAGES', `${name} has no pages. Read it without them.`);
    text = all.filter(page => page.number >= from && page.number <= to)
      .map(page => `--- ${page.label} ---\n${page.text}`).join('\n\n');
    if (!text) throw new XsiteError('NO_PAGES', all[0].label.startsWith('minute') ?
      `Nothing is said then: ${name} has minutes ${all[0].number} to ${all.at(-1).number}.` : `${name} has ${all.length} pages.`);
  }
  const part = text.slice(offset, offset + PART);
  const left = text.length - offset - part.length;
  // From the middle of a remark: say again whose it is.
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  const other = isTranscript(name) && offset > start && offset < text.length && text.startsWith(OTHER, start) ? `${OTHER} …` : '';
  return `# ${name}\n\n${other}${part || 'No text found: it may be scanned pictures.'}` +
    (left > 0 ? `\n\n[${left} characters more: ask again with offset ${offset + PART}]` : '');
}
