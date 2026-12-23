// Where a date or a requirement may come from: announcements, assignment instructions and the text of files.
// Forum posts are left out: they are mostly from students.
import { basename, join } from 'node:path';
import { termOf } from './catalog.js';
import { listFiles, pagesOf } from './files.js';
import { line, readJson } from './text.js';

// [{ kind, id, title, page, text, about }]. `about` says when it was written, for dates without a year.
export async function sourcesOf(folder, data) {
  const items = name => data?.sections?.[name]?.items ?? [];
  const term = termOf(basename(folder));
  const written = { near: data?.taken ?? Date.now(), ...(term.term && { term }) };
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
    if (replaced.has(name) && !ids.has(name)) continue;
    // A file whose text cannot be taken is in the checkup.
    for (const { label, text } of await pagesOf(folder, name).catch(() => [])) {
      found.push({ kind: 'file', id: ids.get(name) ?? null, title: name, page: label, text, about: written });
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
  const wanted = squash(quote);
  return parts.find(({ text }) => squash(text).includes(wanted)) ??
    parts.find((part, i) => i + 1 < parts.length && squash(part.text + parts[i + 1].text).includes(wanted)) ?? null;
}
