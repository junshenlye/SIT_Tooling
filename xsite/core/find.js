// Finds a file from the words a person would use, such as "week 5 lab", in its name, its title and its section.
import { extname, join } from 'node:path';
import { describe } from './catalog.js';
import { wanted } from './download.js';
import { listFiles } from './files.js';
import { line, readJson } from './text.js';
import { isTranscript } from './transcript.js';

export const SAME = { __proto__: null, w: 'week', wk: 'week', lec: 'lecture', lect: 'lecture', tut: 'tutorial', slide: 'slides', note: 'notes',
  one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10' };
export const FILLER = new Set(['the', 'a', 'an', 'for', 'of', 'my', 'me', 'pls', 'please', 'get', 'grab', 'send', 'give', 'show',
  'find', 'need', 'want', 'i', 'to', 'from', 'on', 'in', 'and', 'where', 'what', 'which', 'is', 'are', 'was', 'can', 'could',
  'you', 'have', 'has', 'there', 'any', 'some', 'got', 'file', 'files', 'document', 'documents', 'stuff', 'thing', 'things']);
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

// "ControlStructures" is found by "control structures" as well as "controlstructures".
const written = text => {
  const apart = String(text ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2');
  return apart === text ? parts(text) : [...parts(text), ...parts(apart)];
};
// "week 6" as ['week', '6']. A longer number is a module code.
const counted = words => words.flatMap((word, i) => !digits(word) && /^\d{1,2}$/.test(words[i + 1] ?? '') ? [[word, words[i + 1]]] : []);
// The numbers that a name gives to a unit: 1 and 2 in "Weeks 1 and 2".
const numbersOf = (list, unit) => list.flatMap((word, i) => {
  if (digits(word) || !word.startsWith(unit)) return [];
  const found = [];
  for (let at = i + 1; digits(list[at]) || ['and', 'to'].includes(list[at]); at += 1) if (digits(list[at])) found.push(Number(list[at]));
  return found;
});
// A name that says week 8 is not a file for week 6, whatever other numbers are in it. "Weeks 1 - 6" is one for week 4.
const contradicts = (names, pairs) => pairs.some(([unit, number]) => names.some(list => {
  const said = numbersOf(list, unit);
  return said.length > 0 && !said.includes(Number(number)) &&
    !(said.length > 1 && Math.min(...said) < number && number < Math.max(...said));
}));

// When nothing was found for "1103 week 6": what was counted, and the same words without the number.
export function countedIn(words) {
  const [pair] = counted(parts(words).filter(word => !FILLER.has(word)));
  if (!pair) return null;
  const all = parts(words).filter(word => !FILLER.has(word));
  const at = all.findIndex((word, i) => word === pair[0] && all[i + 1] === pair[1]);
  return { unit: pair[0], number: Number(pair[1]), without: all.toSpliced(at + 1, 1).join(' ') };
}
export const numbersIn = (title, unit) => numbersOf(parts(title), unit);

// Every file of a module, by the title xSiTe gives it. Lecturers' file names can say something else: a file named
// "Topic 6 Answers.pdf" may be titled "Topic 3 Answers". `name` is null for a file that is not saved here.
export async function fileTitles(folder) {
  const items = (await readJson(join(folder, 'data.json')))?.sections?.content?.items ?? [];
  const saved = await readJson(join(folder, 'files', '.saved.json'), {});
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
// `byName` means that only the lecturer's file name says it, not the title on xSiTe.
export const findFiles = async (folder, words, also = '') => rankFiles(await fileTitles(folder), words, also);

const split = new WeakMap(); // The words of a file, taken apart once however often it is searched.
function wordsOf(file, also) {
  if (!split.has(file)) {
    const near = [file.title, ...(file.name && file.name !== file.title ? [file.name] : [])].map(written);
    split.set(file, { near, own: near.flatMap(list => [...list, ...joined(list)]), title: [...near[0], ...joined(near[0])],
      around: [file.section, also, extname(file.name ?? '').slice(1)].map(written).flatMap(list => [...list, ...joined(list)]) });
  }
  return split.get(file);
}

// Every word that finds something here, with how many files have it.
export function vocabulary(files, also, known = new Map()) {
  for (const file of files) {
    const { own, around } = wordsOf(file, also);
    for (const word of new Set([...own, ...around, ...CALLED[file.shown.category] ?? []])) known.set(word, (known.get(word) ?? 0) + 1);
  }
  return known;
}

// How many slips of the finger lie between two words: a letter too many, missing, wrong or swapped. Stops above `most`.
function slips(a, b, most) {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let [before, last] = [[], Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    if (Math.min(...row) > most) return most + 1;
    [before, last] = [last, row];
  }
  return last[b.length];
}

// The same search with typing mistakes put right and unknown words left out, or null when that changes nothing or
// does not leave most of what was asked. Numbers are never touched: week 6 is not a mistake for week 5.
export const UNITS = ['week', 'lab', 'topic', 'tutorial', 'lecture', 'quiz', 'part', 'chapter', 'unit', 'lesson'];
export function repair(words, known) {
  const asked = parts(words).filter(word => !FILLER.has(word));
  const all = [...known.keys()];
  // "wek 6": what a number counts is never left out, because the number alone would mean anything.
  const counts = i => /^\d{1,2}$/.test(asked[i + 1] ?? '');
  const fixed = asked.map((word, i) => {
    if (digits(word) || has(all, word)) return word;
    const unit = counts(i) && UNITS.find(other => slips(word, other, 1) <= 1);
    if (unit) return unit;
    const most = word.length < 4 ? 0 : word.length < 8 ? 1 : 2;
    let best = null;
    for (const other of most ? all : []) {
      if (/\d/.test(other) || other.length < 4) continue;
      const count = slips(word, other, most);
      if (count <= most && (!best || count < best.count || (count === best.count && known.get(other) > known.get(best.other)))) best = { other, count };
    }
    return best?.other ?? null;
  });
  const kept = fixed.filter(Boolean);
  if (fixed.some((word, i) => !word && counts(i))) return null;
  if (!kept.some(word => !digits(word)) || kept.length * 2 <= asked.length || kept.join(' ') === asked.join(' ')) return null;
  return kept.join(' ');
}

// `files` comes from fileTitles, always with the same `also`.
export function rankFiles(files, words, also = '') {
  const asked = parts(words).filter(word => !FILLER.has(word));
  if (!asked.length) return [];
  const fit = (wantedWords, loose) => files.map(file => {
    const { near, own, around, title } = wordsOf(file, also);
    const all = [...own, ...around, ...CALLED[file.shown.category] ?? []];
    const named = wantedWords.filter(word => has(own, word)).length;
    const seen = [...title, ...around, ...CALLED[file.shown.category] ?? []];
    // A number that only the file name has, beside a title with other numbers, is a coincidence.
    // The title goes before the file name when the two name different topics.
    const wrong = contradicts([near[0]], counted(asked)) || (loose && (contradicts(near, counted(asked)) ||
      (title.some(digits) && wantedWords.some(word => digits(word) && !has(seen, word)))));
    // "week 5 lecture" means the slides at least as much as what was said over them.
    const aside = named > 0 && isTranscript(file.name) && !wantedWords.some(word => /^(transcri|vtt|srt)/.test(word)) ? 1 : 0;
    return { ...file, loose, byName: !wantedWords.every(word => has(seen, word)), sure: !loose && !aside && wantedWords.length > 1 && named === wantedWords.length,
      // A number in the name itself says most.
      score: !wrong && wantedWords.every(word => has(all, word)) ?
        1 + named + wantedWords.filter(word => /\d/.test(word) && has(own, word)).length - aside : 0 };
  }).filter(found => found.score).sort((a, b) => b.score - a.score);
  const exact = fit(phrases(asked), false);
  return exact.length ? exact : fit(asked, true);
}
