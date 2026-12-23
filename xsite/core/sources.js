// Where a date or a requirement may come from: announcements, assignment instructions and the text of files.
// Forum posts and lecture transcripts are left out: students speak there too, and captions mishear numbers.
import { basename, join } from 'node:path';
import { termOf } from './catalog.js';
import { listFiles, pagesOf } from './files.js';
import { line, readJson } from './text.js';
import { isTranscript } from './transcript.js';

// [{ kind, id, title, page, text, about }]. `about` says when it was written, for dates without a year.
export async function sourcesOf(folder, data) {
  const items = name => data?.sections?.[name]?.items ?? [];
  const term = termOf(basename(folder));
  const near = data?.taken ?? Date.now();
  const written = { near, ...(term.term && { term }) };
  // "AY2025/26" on a page of this year's module: an old copy, so its days are a guess.
  const older = text => {
    const years = [...text.matchAll(/\bAY\s?(20\d\d)/g)].map(([, year]) => Number(year));
    return years.length > 0 && years.every(year => year < term.year);
  };
  const found = items('announcements').map(item => ({ kind: 'announcement', id: item.id ?? null, title: line(item.title), page: '',
    text: item.body ?? '', posted: Date.parse(item.posted) || 0,
    about: Date.parse(item.posted) ? { at: Date.parse(item.posted) } : written }));
  for (const item of items('assignments')) {
    found.push({ kind: 'assignment', id: item.id ?? null, title: line(item.title), page: '', text: item.instructions ?? '', about: written });
  }
  const saved = await readJson(join(folder, 'files', '.saved.json'), {});
  const ids = new Map(Object.entries(saved).map(([id, { name }]) => [name, id]));
  const replaced = new Set(Object.values(saved).flatMap(({ old }) => old ?? [])); // The lecturer uploaded a newer copy.
  for (const name of await listFiles(folder)) {
    if (isTranscript(name) || (replaced.has(name) && !ids.has(name))) continue;
    // A file whose text cannot be taken is in the checkup.
    for (const { label, text } of await pagesOf(folder, name).catch(() => [])) {
      found.push({ kind: 'file', id: ids.get(name) ?? null, title: name, page: label, text, about: older(text) ? { near } : written });
    }
  }
  return found;
}

export const sourceName = ({ kind, title, page }) => `${kind} "${title}"${page ? `, ${page}` : ''}`;

// White space is left out: the text of a PDF breaks its lines anywhere. Curly quotes and long dashes count as plain ones.
export const squash = text => String(text ?? '').normalize('NFKC').replace(/[\s\u200b-\u200d\ufeff\u00ad]+/g, '')
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[‐‑–—]/g, '-');

// The part of one thing (the page of a file) that holds the quote, or null. A quote may run on to the next page.
export function holding(sources, { kind, id, title }, quote) {
  const parts = sources.filter(source => source.kind === kind && (id === null ? source.title === title : String(source.id) === String(id)));
  // "5 Oct" is not in "15 Oct".
  const wanted = new RegExp(squash(quote).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&').replace(/^(?=\d)/, '(?<!\\d)').replace(/(?<=\d)$/, '(?!\\d)'));
  return parts.find(({ text }) => wanted.test(squash(text))) ??
    parts.find((part, i) => i + 1 < parts.length && wanted.test(squash(part.text + parts[i + 1].text))) ?? null;
}
