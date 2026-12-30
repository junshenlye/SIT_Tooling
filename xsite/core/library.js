// Reads the last snapshot from disk. Nothing here contacts xSiTe.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SNAPSHOT_DIR, XsiteError } from './config.js';
import { listFiles } from './files.js';
import { loadForums, thread } from './forums.js';
import { noteOn, section } from './snapshot.js';
import { line, quote, readJson, when } from './text.js';

const missing = () => new XsiteError('NO_SNAPSHOT', 'There is no snapshot yet. Take one first.');
const plain = text => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

async function folders(root) {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => { throw missing(); });
  return entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
}

// The one module folder whose name contains every word of `match`.
export async function findModule(match, root = SNAPSHOT_DIR) {
  const all = await folders(root);
  const words = plain(match).split(' ');
  const found = all.filter(name => words.every(word => plain(name).includes(word)));
  if (found.length === 1) return join(root, found[0]);
  throw new XsiteError(found.length ? 'SEVERAL_MODULES' : 'NO_SUCH_MODULE',
    `${found.length ? 'Several modules match' : 'No module matches'}. Use one of: ${(found.length ? found : all).join(', ')}`);
}

// An overview written by an earlier version links to files that a model cannot open, so only the name is kept.
export const readOverview = (root = SNAPSHOT_DIR) => readFile(join(root, 'overview.md'), 'utf8')
  .then(text => text.replace(/^- \[(.*)\]\([^)\s]*\/summary\.md\)$/gm, '- $1'), () => { throw missing(); });

export async function readModule(match, root = SNAPSHOT_DIR) {
  const folder = await findModule(match, root);
  const summary = await readFile(join(folder, 'summary.md'), 'utf8').catch(() => { throw missing(); });
  return { summary, files: (await listFiles(folder)).map(name => join(folder, 'files', name)) };
}

export const PARTS = ['announcements', 'grades', 'assignments', 'quizzes', 'due', 'content'];
const PAGE = 10_000;

// What is needed most, without the long lists: those are named and counted, and `part` gives one of them.
export async function readBrief(match, part, offset = 0, root = SNAPSHOT_DIR) {
  const folder = await findModule(match, root);
  const data = await readJson(join(folder, 'data.json'));
  if (!data) throw missing();
  const head = `# ${line(data.name)}\n\nTaken ${when(data.taken)}.\n`;
  if (part) {
    if (!PARTS.includes(part)) throw new XsiteError('NO_SUCH_PART', `Use one of: ${PARTS.join(', ')}.`);
    const text = section(part, data.sections[part]) + (part !== 'assignments' ? '' :
      data.sections.assignments.items.filter(item => item.instructions?.trim())
        .map(item => `\n### ${line(item.title)}: instructions\n\n${quote(item.instructions)}\n`).join(''));
    const left = text.length - offset - PAGE;
    return head + text.slice(offset, offset + PAGE) +
      (left > 0 ? `\n[${left} characters more: ask again with offset ${offset + PAGE}]\n` : '');
  }
  const news = data.sections.announcements;
  const sections = new Map();
  for (const item of data.sections.content.items) {
    const name = line(item.section).split(' / ')[0] || '(top)';
    sections.set(name, (sections.get(name) ?? 0) + 1);
  }
  const { files } = await readModule(match, root).catch(() => ({ files: [] }));
  return [head.trimEnd(),
    ...['due', 'assignments', 'quizzes', 'grades'].map(name => section(name, data.sections[name]).trim()),
    `## Announcements\n\n${noteOn(news)}${news.items.length} in all, newest first; part "announcements" has the text.\n` +
      [...news.items].sort((a, b) => Date.parse(b.posted) - Date.parse(a.posted)).slice(0, 5)
        .map(item => `- ${when(item.posted)}: ${line(item.title)}`).join('\n'),
    `## Content\n\n${noteOn(data.sections.content)}Part "content" lists the items.\n` +
      [...sections].map(([name, count]) => `- ${name} (${count})`).join('\n'),
    `## Downloaded files\n\n${files.map(file => `- ${file.slice(file.lastIndexOf('/') + 1)}`).join('\n') || 'None.'}`,
  ].join('\n\n') + '\n';
}

export const readThread = async (match, id, root = SNAPSHOT_DIR) =>
  thread(await loadForums(await findModule(match, root)), id);
