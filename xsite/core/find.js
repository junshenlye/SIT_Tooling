// Finds a file from the words a person would use, such as "week 5 lab", in its name, its title and its section.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { wanted } from './download.js';
import { listFiles } from './files.js';

const SAME = { wk: 'week', lec: 'lecture', lect: 'lecture', tut: 'tutorial', slide: 'slides', note: 'notes' };
const parts = text => (String(text ?? '').toLowerCase().match(/[a-z]+|\d+/g) ?? [])
  .map(part => /^\d/.test(part) ? String(Number(part)) : SAME[part] ?? part);
// "week 3" is one thing: it must not match "weeks 2 and 3".
const pairs = words => words.flatMap((word, i) => /^\d/.test(words[i + 1]) && !/^\d/.test(word) ? [word + words[i + 1]] : []);
const phrases = words => words.flatMap((word, i) => /^\d/.test(word) ?
  (i && !/^\d/.test(words[i - 1]) ? [words[i - 1] + word] : [word]) : /^\d/.test(words[i + 1]) ? [] : [word]);
const has = (all, word) => all.some(part => /\d/.test(word) || word.length < 3 ? part === word : part.startsWith(word));

// [{ id, name, title, score, sure }], best first. `name` is null for a file that is not saved here, and `sure` means
// that there were several words, and all of them are in its own name.
export async function findFiles(folder, words, also = '') {
  const json = file => readFile(file, 'utf8').then(JSON.parse, () => null);
  const asked = phrases(parts(words));
  if (!asked.length) return [];
  const items = (await json(join(folder, 'data.json')))?.sections?.content?.items ?? [];
  const saved = await json(join(folder, 'files', '.saved.json')) ?? {};
  const names = new Set(await listFiles(folder));
  const files = items.filter(wanted).map(item => {
    const name = names.has(saved[item.id]?.name) ? saved[item.id].name : null;
    names.delete(name);
    return { id: item.id, name, title: item.title, section: item.section };
  });
  for (const name of names) files.push({ id: null, name, title: name, section: '' });
  return files.map(({ section, ...file }) => {
    const near = parts(`${file.name ?? ''} ${file.title}`);
    near.push(...pairs(near));
    const around = parts(`${section} ${also}`);
    const all = [...near, ...around, ...pairs(around)];
    // A word in the name itself says more than one in the section it sits in.
    const named = asked.filter(word => has(near, word)).length;
    return { ...file, score: asked.every(word => has(all, word)) ? 1 + named : 0, sure: asked.length > 1 && named === asked.length };
  }).filter(found => found.score).sort((a, b) => b.score - a.score);
}
