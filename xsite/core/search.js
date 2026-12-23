// Works on what is already on disk. `search` finds words; `hints` finds what was said about assessment.
// Both answer with short excerpts and where they came from, so a model reads a few lines and not whole files.
import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { addressOf } from './catalog.js';
import { SNAPSHOT_DIR, XsiteError } from './config.js';
import { wanted } from './download.js';
import { pagesOf } from './files.js';
import { fileTitles } from './find.js';
import { threads } from './forums.js';
import { findModule } from './library.js';
import { line, when } from './text.js';

const EXCERPT = 220;
const COMMON = new Set(['a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'do', 'does', 'for', 'from', 'how', 'i', 'in',
  'is', 'it', 'my', 'of', 'on', 'or', 'the', 'to', 'what', 'when', 'where', 'which', 'with']);

const json = file => readFile(file, 'utf8').then(JSON.parse, () => null);
const tokens = text => String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const nameOf = folder => basename(folder).replace(/_\d+$/, '').replaceAll('-', ' ');
// The code alone, when only one module has it.
const codeOf = folder => /^[A-Z]{2,4}\d{4}[A-Z]?\b/.exec(basename(folder))?.[0];
const shortNames = folders => new Map(folders.map(folder => [folder,
  codeOf(folder) && folders.filter(other => codeOf(other) === codeOf(folder)).length === 1 ? codeOf(folder) : nameOf(folder)]));

// Everything readable in one module. Parts of one thing (pages of a file, posts of a thread) share a `source`.
async function* entries(folder) {
  const data = await json(join(folder, 'data.json'));
  const items = name => data?.sections?.[name]?.items ?? [];
  for (const item of items('assignments')) {
    yield { kind: 'assignment', source: `assignment "${line(item.title)}", due ${when(item.due)}`, title: item.title,
      text: `${item.instructions ?? ''}\n${item.feedback ?? ''}` };
  }
  for (const item of items('quizzes')) {
    yield { kind: 'quiz', source: `quiz "${line(item.title)}", due ${when(item.due)}`, title: item.title, text: '' };
  }
  for (const item of items('announcements')) {
    yield { kind: 'announcement', source: `announcement "${line(item.title)}", ${when(item.posted)}`,
      title: item.title, text: item.body, at: Date.parse(item.posted) };
  }
  for (const item of items('content')) {
    if (wanted(item)) continue; // A file, which is listed below.
    const type = item.type === 'Broken' ? 'file missing on xSiTe itself' : item.type === 'Link' ? 'link' :
      `${item.type === 'ContentService' && !/\.(mp4|mov|m4v)$/i.test(item.title) ? 'interactive lesson' : 'video or lesson'}, opens only on xSiTe`;
    let address = '';
    try { address = ` ${addressOf(data.id, item)}`; } catch { /* Not every link is a real address. */ }
    yield { kind: 'content', source: `${line(item.section)} / ${line(item.title)} [${type}]${address}`,
      title: `${item.section} ${item.title}`, text: '' };
  }
  for (const { name, title } of await fileTitles(folder)) {
    if (!name) continue;
    const same = title === name || name.toLowerCase().startsWith(title.toLowerCase());
    // A file whose text cannot be taken can still be found by its name.
    const pages = await pagesOf(folder, name).catch(() => [{ label: '', text: '' }]);
    for (const { label, text } of pages) yield { kind: 'file', source: `file "${name}"${same ? '' : ` titled "${title}"`}`,
      part: label, title: `${name} ${title}`, text };
  }
  const forums = await json(join(folder, 'forums.json'));
  for (const topic of forums?.topics ?? []) {
    for (const thread of threads(topic)) {
      const source = `forum thread ${thread.id} "${line(thread.first.subject)}"`;
      for (const post of thread.posts) {
        yield { kind: 'post', source, part: `post ${post.id}`, title: thread.first.subject, text: post.text,
          at: Date.parse(post.posted) };
      }
    }
  }
}

async function foldersFor(module, root) {
  if (module) return [await findModule(module, root)];
  const found = (await readdir(root, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory())
    .map(entry => join(root, entry.name)).sort();
  if (!found.length) throw new XsiteError('NO_SNAPSHOT', 'There is no snapshot yet. Take one first.');
  return found;
}

function excerpt(text, words) {
  const flat = line(text);
  const lower = flat.toLowerCase();
  // The stretch that holds the most of the words.
  let start = 0;
  let most = 0;
  for (const word of words) {
    for (let at = lower.indexOf(word), tries = 0; at >= 0 && tries < 50; at = lower.indexOf(word, at + 1), tries += 1) {
      const from = Math.max(0, at - 60);
      const near = lower.slice(from, from + EXCERPT);
      const count = words.filter(other => near.includes(other)).length;
      if (count > most) [start, most] = [from, count];
    }
  }
  return (start ? '…' : '') + flat.slice(start, start + EXCERPT) + (start + EXCERPT < flat.length ? '…' : '');
}

// "inherit" also finds "inheritance"; short words and numbers must match whole.
const matches = (token, word) => word.length >= 4 ? token.startsWith(word) : token === word;

// BM25: a rare word counts for more than a common one, and a long page does not win by being long.
export async function search({ query, module, limit = 6 }, root = SNAPSHOT_DIR) {
  const all = tokens(query);
  const useful = all.filter(word => !COMMON.has(word));
  const words = [...new Set(useful.length ? useful : all)];
  if (!words.length) throw new XsiteError('NO_WORDS', 'Give at least one word to look for.');

  const folders = await foldersFor(module, root);
  const names = shortNames(folders);
  const documents = [];
  const holding = words.map(() => 0);
  let total = 0;
  for (const folder of folders) {
    for await (const entry of entries(folder)) {
      const body = tokens(entry.text);
      const title = tokens(entry.title);
      total += body.length;
      const counts = words.map(word => body.filter(token => matches(token, word)).length +
        (title.some(token => matches(token, word)) ? 3 : 0));
      counts.forEach((count, i) => { if (count) holding[i] += 1; });
      documents.push({ ...entry, folder, counts, length: body.length });
    }
  }
  const average = total / documents.length || 1;
  const weight = holding.map(count => Math.log(1 + (documents.length - count + 0.5) / (count + 0.5)));
  const sources = new Map();
  for (const found of documents.filter(entry => entry.counts.some(Boolean))) {
    found.score = found.counts.reduce((sum, count, i) =>
      sum + weight[i] * count * 2.2 / (count + 1.2 * (0.25 + 0.75 * found.length / average)), 0);
    const key = `${found.folder}\n${found.source}`;
    sources.set(key, [...(sources.get(key) ?? []), found]);
  }
  // One answer per file or thread, with its best parts named.
  const best = [...sources.values()].map(parts => parts.sort((a, b) => b.score - a.score))
    .sort((a, b) => b[0].score - a[0].score);
  if (!best.length) return 'Nothing found. Try fewer or different words.';
  const shown = best.slice(0, Math.min(Math.max(1, limit), 20));
  const missing = words.filter((_, i) => !holding[i]);
  return [
    ...shown.map(parts => {
      const where = parts.filter(part => part.part).slice(0, 4).map(part => part.part).join(', ');
      const text = excerpt(parts[0].text, words);
      return `- ${names.get(parts[0].folder)} | ${parts[0].source}${where && ` | ${where}`}${text && `\n  ${text}`}`;
    }),
    ...(best.length > shown.length ? [`${best.length - shown.length} more places. Add a word or a module to narrow it.`] : []),
    ...(missing.length ? [`Not found anywhere: ${missing.join(', ')}.`] : []),
  ].join('\n');
}

// What a sentence has to mention to count, most useful first.
const SIGNALS = [
  ['What is in or out', /\b(will|won'?t|not|is|are|be)\b.{0,40}\b(tested|examinable|examined|assessed|in the (quiz|exam|test))\b|\b(quiz|exam|test)\b.{0,60}\b(cover(s|ed)?|includes?|focus(es)?|based on|topics?|excludes?)\b/i],
  ['Format and rules', /\b(open|closed)[- ]?book\b|\bcheat ?sheets?\b|\bcalculators?\b|\bmcqs?\b|\bmultiple[- ]choice\b|\blockdown\b|\b(quiz|exam|test)\b.{0,60}\b(minutes|hours?|questions)\b/i],
  ['Marks', /\b\d{1,3} ?%.{0,60}\b(quiz|exam|test|project|lab|assignment|grade|module|final)|\b(quiz|exam|test|project|lab|assignment|final)\b.{0,60}\b\d{1,3} ?%|\bweightage\b/i],
  ['Hints', /\b(common (mistake|error)s?|many (of you|students)|make sure you (know|understand|can)|important to (know|understand|note)|hint|practi[cs]e (quiz|questions?|paper)|past (year|paper)s?|revision)\b/i],
];
const MOST = 8;

export async function hints({ module }, root = SNAPSHOT_DIR) {
  const folder = await findModule(module, root);
  const groups = SIGNALS.map(([name]) => ({ name, found: [] }));
  const seen = new Set();
  for await (const entry of entries(folder)) {
    if (!['announcement', 'assignment', 'post', 'file'].includes(entry.kind)) continue;
    for (const sentence of String(entry.text ?? '').split(/(?<=[.!?])\s+|\n+/)) {
      const text = line(sentence);
      const at = text.length < 20 || seen.has(text) ? -1 : SIGNALS.findIndex(([, pattern]) => pattern.test(text));
      if (at < 0) continue;
      seen.add(text);
      groups[at].found.push({ ...entry, text: text.length > 260 ? `${text.slice(0, 259)}…` : text });
    }
  }
  // Lecturers' announcements first, then the newest: a later message corrects an earlier one.
  const rank = { announcement: 0, assignment: 1, file: 2, post: 3 };
  const parts = groups.filter(group => group.found.length).map(({ name, found }) => {
    found.sort((a, b) => rank[a.kind] - rank[b.kind] || (b.at || 0) - (a.at || 0));
    const rows = found.slice(0, MOST).map(item =>
      `- "${item.text}"\n  ${item.source}${item.part ? `, ${item.part}` : ''}`);
    const left = found.length - rows.length;
    return `## ${name}\n\n${rows.join('\n')}${left ? `\n${left} more: search for the words you need.` : ''}`;
  });
  return `# What was said about assessment: ${nameOf(folder)}\n\nExact sentences, picked by wording. Forum posts may ` +
    `be from students. A quiz may cover things nobody mentioned.\n\n${parts.join('\n\n') || 'Nothing found.'}\n`;
}
