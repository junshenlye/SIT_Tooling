// Finds a file from the words a person would use, such as "week 5 lab", in its name, its title and its section.
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { describe } from './catalog.js';
import { wanted } from './download.js';
import { listFiles } from './files.js';
import { line } from './text.js';

const SAME = { w: 'week', wk: 'week', lec: 'lecture', lect: 'lecture', tut: 'tutorial', slide: 'slides', note: 'notes',
  one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10' };
const FILLER = new Set(['the', 'a', 'an', 'for', 'of', 'my', 'me', 'pls', 'please', 'get', 'grab', 'send', 'give', 'show',
  'find', 'need', 'want', 'i', 'to', 'from', 'on', 'in', 'and']);
// What people call a file of each kind, whatever its name says.
const CALLED = { Lectures: ['lecture', 'slides', 'notes'], Labs: ['lab'], Tutorials: ['tutorial'], Assignments: ['assignment'] };

const digits = word => /^\d/.test(word ?? '');
const parts = text => (String(text ?? '').toLowerCase().match(/[a-z]+|\d+/g) ?? [])
  .map(part => digits(part) ? String(Number(part)) : SAME[part] ?? part);
// "week 3" is one thing: it must not match "weeks 2 and 3".
const joined = words => words.flatMap((word, i) => digits(words[i + 1]) && !digits(word) ? [word + words[i + 1]] : []);
const phrases = words => words.flatMap((word, i) => digits(word) ? (i && !digits(words[i - 1]) ? [words[i - 1] + word] : [word]) :
  digits(words[i + 1]) ? [] : [word]);
const has = (all, word) => all.some(part => /\d/.test(word) || word.length < 3 ? part === word : part.startsWith(word));

// Every file of a module, by the title xSiTe gives it. Lecturers' file names can say something else: a file named
// "Topic 6 Answers.pdf" may be titled "Topic 3 Answers". `name` is null for a file that is not saved here.
export async function fileTitles(folder) {
  const json = file => readFile(file, 'utf8').then(JSON.parse, () => null);
  const items = (await json(join(folder, 'data.json')))?.sections?.content?.items ?? [];
  const saved = await json(join(folder, 'files', '.saved.json')) ?? {};
  const names = new Set(await listFiles(folder));
  const times = new Map();
  for (const item of items) times.set(line(item.title), (times.get(line(item.title)) ?? 0) + 1);
  const files = items.filter(wanted).map(item => {
    const name = names.has(saved[item.id]?.name) ? saved[item.id].name : null;
    names.delete(name);
    // A title that several items share, such as "Slides", says less than the file name.
    const title = name && times.get(line(item.title)) > 1 ? name : line(item.title);
    const end = extname(name ?? '');
    const shown = describe(title.toLowerCase().endsWith(end.toLowerCase()) ? title : title + end);
    if (shown.category === 'Other' && name) shown.category = describe(name).category;
    return { id: item.id, name, title, section: item.section ?? '', shown };
  });
  for (const name of names) files.push({ id: null, name, title: name, section: '', shown: describe(name) });
  return files;
}

// The files that fit, best first, each with a `score`. `sure` means that there were several words and all of them are in
// its own name. `loose` means that nothing fits exactly, so "tutorial 3" was also taken as "Tutorial, Topic 3".
export async function findFiles(folder, words, also = '') {
  const asked = parts(words).filter(word => !FILLER.has(word));
  if (!asked.length) return [];
  const files = await fileTitles(folder);
  const fit = (wantedWords, loose) => files.map(file => {
    const near = [file.title, ...(file.name && file.name !== file.title ? [file.name] : [])].map(parts);
    const own = near.flatMap(list => [...list, ...joined(list)]);
    const around = [file.section, also].map(parts).flatMap(list => [...list, ...joined(list)]);
    const all = [...own, ...around, ...CALLED[file.shown.category] ?? []];
    const named = wantedWords.filter(word => has(own, word)).length;
    return { ...file, loose, sure: !loose && wantedWords.length > 1 && named === wantedWords.length,
      // A number in the name itself says most.
      score: wantedWords.every(word => has(all, word)) ?
        1 + named + wantedWords.filter(word => /\d/.test(word) && has(own, word)).length : 0 };
  }).filter(found => found.score).sort((a, b) => b.score - a.score);
  const exact = fit(phrases(asked), false);
  return exact.length ? exact : fit(asked, true);
}
