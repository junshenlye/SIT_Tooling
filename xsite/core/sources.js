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
