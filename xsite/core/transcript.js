// A lecture transcript (VTT, SRT or plain text) as text to read: one block for each minute, without speakers' names.
import { XsiteError } from './config.js';
import { decode } from './text.js';

export const OTHER = '[other speaker]';
export const WHO = `In a transcript, unmarked words are from whoever speaks most, usually the lecturer, and "${OTHER}" is anyone else. ` +
  "When a file names no speakers nothing is marked, so any of it may be a student's.";
export const isTranscript = name => /\.(vtt|srt)$|transcript.*\.txt$/i.test(name ?? '');

const TIME = String.raw`(?:(\d{1,3}):)?(\d{1,4}):(\d{1,2})(?:[.,]\d{1,3})?`;
const TIMING = new RegExp(String.raw`^\s*${TIME}\s*-->\s*${TIME}(?=\s|$)`);
const seconds = (hours, minutes, rest) => Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(rest);
// Only what is known to be a tag: "if x < 5 and y > 3" is speech.
const TAGS = /<\/?(?:[cibus]|ruby|rt)(?:\.[^\s<>]*)?>|<\/?(?:v|lang|font)\b[^<>]*>|<(?:\d+:)?\d+:\d+(?:[.,]\d+)?>|\{\\[^{}]*\}/gi;

// [{ at, end, lines }] in seconds, in order. Words under a damaged time stay with the cue before them.
function cuesOf(text) {
  const lines = text.split('\n');
  const vtt = lines[0].startsWith('WEBVTT');
  const cues = [];
  let last = 0; // The newest cue number.
  let comment = false;
  for (const [i, value] of lines.entries()) {
    const found = TIMING.exec(value);
    const now = value.trim();
    const first = !lines[i - 1]?.trim();
    if (!now) comment = false;
    else if (found) {
      comment = false;
      cues.push({ at: seconds(...found.slice(1, 4)), end: seconds(...found.slice(4, 7)), lines: [] });
    } else if (first && /^(NOTE|STYLE|REGION)(\s|$)/.test(now)) comment = true;
    if (!now || found || comment || now.includes('-->')) continue;
    // The line above a time is the cue's number or name, not speech.
    if (lines[i + 1]?.includes('-->') && (first ? vtt || /^\S*\d\S*$/.test(now) : now === String(last + 1))) {
      last = Number(now) || last + 1;
      continue;
    }
    cues.at(-1)?.lines.push(value);
  }
  return cues.sort((a, b) => a.at - b.at);
}

// Words that start a phrase before a colon in speech, and are nobody's name.
const ORDINARY = new Set(('note notes example examples question questions answer answers step part option topic section chapter week ' +
  'slide slides page figure table exercise problem hint tip warning remember important recall definition theorem proof lemma ' +
  'case task lab tutorial quiz exam test module lecture assignment input output result rule point number reason summary ' +
  'conclusion agenda reminder ok okay so now next first second third finally yes no well right also again then here today ' +
  'key main big music applause laughter laughs silence inaudible noise crosstalk blank_audio').split(' '));
const VERBS = 'is are was were be has have if when what how why which because so do does say says means called can will would should let\'s';
const SPEECH = new Set((`${VERBS} the a an that this these it you it's we they he she i about with from into there but or not here basically ` +
  'actually just like then to of for in on and my your our').split(' '));
const SENTENCE = new Set(VERBS.split(' '));
const JOINING = new Set(['bin', 'binte', 'bte', 'bt', 'de', 'van', 'der', 'den', 'al', 's/o', 'd/o', 'a/l', 'a/p', 'and']);

const keyOf = name => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() || '?';

// "Name: words", ">> Name: words" or "[Name] words", if the start could be a name.
function labelOf(text) {
  const [, mark, boxed, name = boxed, rest] = /^(>>+\s*|[-–]\s*)?(?:[[(]([^\])]{1,80})[\])]\s*[:：]?|([^:：]{1,80})[:：](?=\s|\p{L}|$))\s*(.*)$/u.exec(text) ?? [];
  if (!name) return null;
  const parts = name.replace(/\([^)]*\)/g, ' ').split(/\s+/).map(part => part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean);
  const some = words => parts.some(part => words.has(part.toLowerCase()));
  if (parts.length > 10 || (parts.length && parts.every(part => /^(\d{1,4}|\p{L})$/u.test(part) || ORDINARY.has(part.toLowerCase())))) return null;
  return { name: keyOf(name), rest, marked: Boolean(mark), one: parts.length === 1, ordinary: ORDINARY.has(parts[0]?.toLowerCase()),
    capitals: parts.every(part => /^[\p{Lu}\p{Lo}\d]/u.test(part) || JOINING.has(part)), speech: some(SPEECH), sentence: some(SENTENCE) };
}

// How often each name is a label, and is spoken: at all, without a capital, and with one inside a sentence.
function countsOf(lines) {
  const counts = new Map();
  for (const { label } of lines) {
    if (label) counts.set(label.name, { times: (counts.get(label.name)?.times ?? 0) + 1, spoken: 0, small: 0, inside: 0 });
  }
  for (const { label, text } of counts.size ? lines : []) {
    const said = label?.rest ?? text;
    const words = [...said.matchAll(/[\p{L}\p{N}]+/gu)];
    for (const [i, { 0: word, index }] of words.entries()) {
      for (let size = 1; size <= 4 && i + size <= words.length; size += 1) {
        const count = counts.get(words.slice(i, i + size).join(' ').toLowerCase());
        if (!count) continue;
        count.spoken += 1;
        if (/^\p{Ll}/u.test(word)) count.small += 1;
        else if (/^\p{Lu}/u.test(word) && /[\p{Ll}\d,] $/u.test(said.slice(Math.max(0, index - 2), index))) count.inside += 1;
      }
    }
  }
  return counts;
}

// Takes the names off. `groups` holds the lines of each cue as { voice, text }; each line gets a `who`, which is only
// for telling speakers apart. "Python: a language" looks like "Mia: a question", so the whole file decides: how many
// cues have a label, whether it comes back, and whether it is also spoken about. In doubt a full name goes.
function nameless(groups) {
  const lines = groups.flat();
  const known = new Set();
  for (const entry of lines) {
    if (entry.voice) known.add(keyOf(entry.voice));
    entry.label = labelOf(entry.text);
  }
  const counts = countsOf(lines);
  // Spoken about, like "Python" and "binary search". "Will" and "Mark" are ordinary words too, so one word needs its capital.
  const often = (label, spoken) => counts.get(label.name)[spoken] > counts.get(label.name).times + 2;
  const subject = label => often(label, 'spoken') || counts.get(label.name).small > counts.get(label.name).times;
  const labels = lines.flatMap(({ label }) => label ?? []);
  const share = groups.filter(([line]) => line?.label && !line.label.ordinary && !line.label.sentence).length / groups.length;
  const every = share >= 0.9; // As Zoom does.
  const tagged = lines.filter(({ voice }) => voice).length * 4 >= lines.length;
  const marked = labels.filter(label => label.marked).length;
  const marks = marked > 0 && marked * 2 >= labels.length;
  const person = label => label.capitals && !label.ordinary && !subject(label);
  const named = share >= 0.5 || (lines[0]?.label && person(lines[0].label)) || labels.some(label => person(label) && counts.get(label.name).times > 1);
  const isName = label => {
    if (label.marked) return true;
    if (tagged || marks) return false;
    if (every) return true;
    if (label.ordinary || (label.one ? often(label, 'inside') : subject(label))) return false;
    return label.capitals ? named || !label.one : named && !(share >= 0.5 ? label.sentence : label.speech);
  };
  for (const [line] of groups) if (line?.label && !line.voice && isName(line.label)) known.add(line.label.name);
  for (const { voice, label } of lines) if (label?.marked && !voice) known.add(label.name);

  // A line without a name goes on with the speaker before it, if this file names its speakers at all. Where every cue
  // has a name, one without is somebody unknown.
  const goesOn = known.size > 0 && (named || tagged || marks);
  let who;
  for (const group of groups) {
    for (const [i, entry] of group.entries()) {
      const { voice, label } = entry;
      // Inside a cue only a full name, or one that is known, can be another speaker.
      const cut = label && (known.has(label.name) || (i > 0 && !voice && !label.one && label.capitals && isName(label)));
      const own = voice ? keyOf(voice) : cut ? label.name : every && !i ? '?' : undefined;
      if (own || goesOn) who = own ?? who;
      entry.who = own ?? (goesOn ? who : undefined);
      if (cut) entry.text = label.rest;
    }
  }
}

// The one who says most is unmarked. Everyone else is marked, on a line of their own.
function mainOf(turns) {
  const count = new Map();
  for (const { who, words } of turns) count.set(who, (count.get(who) ?? 0) + words.length);
  return [...count].reduce((a, b) => b[1] > a[1] ? b : a, [undefined, 0])[0];
}
const show = (turns, main) => turns.map(({ who, words }) => `${who === main ? '' : `${OTHER} `}${words.join(' ')}`).join('\n');

// A line of three dashes would look like a heading.
const wordsOf = text => text.split(/\s+/).filter(Boolean).map(word => /^-{3,}$/.test(word) ? '–' : word);
const clean = text => decode(text.replace(TAGS, '')).replace(/\s+/g, ' ').trim();

// The lines of one cue, a new one for each <v Name>. A name whose tag is never closed runs to the end of its line.
function voices(lines) {
  const text = lines.join('\n').replace(/<v[\s.][^<>]*>/gi, tag => tag.replace(/\n/g, ' ')).replace(/^\s*<v[\s.][^>\n]*$/gim, '$&>');
  const parts = text.split(/<v(?:\.[^\s>]*)?\s+([^>]*)>/i);
  return parts.flatMap((part, i) => i % 2 ? [] : part.split('\n').map(clean)
    .flatMap(value => value ? [{ voice: i ? decode(parts[i - 1]) : undefined, text: value }] : []));
}

// How many words at the start of a cue were already on screen: captions that roll or grow show them again. One or two
// words count only when they are a whole cue or start a line, because "very" can also be said twice.
function repeated(before, words) {
  const same = (a, b) => a.word === b.word && a.who === b.who;
  for (let count = Math.min(before.length, words.length, 200); count > 0; count -= 1) {
    const whole = count === words.length || before[before.length - count].first;
    if ((count >= 3 || whole) && words.slice(0, count).every((word, i) => same(word, before[before.length - count + i]))) return count;
  }
  return 0;
}

const heading = minute => `--- minute ${minute} (${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, '0')}:00) ---`;

function byMinute(cues) {
  const groups = cues.map(cue => voices(cue.lines));
  nameless(groups);
  const minutes = new Map();
  let before = { words: [], end: 0 };
  for (const [i, { at, end }] of cues.entries()) {
    const words = groups[i].flatMap(({ who, text }) => wordsOf(text).map((word, j) => ({ word, who, first: !j })));
    if (!words.length) continue;
    const old = at <= before.end + 2 ? repeated(before.words, words) : 0;
    before = { words, end: Math.max(at, end) };
    const minute = Math.floor(at / 60); // A cue belongs to the minute in which it starts.
    for (const { word, who } of words.slice(old)) {
      if (!minutes.has(minute)) minutes.set(minute, []);
      const turns = minutes.get(minute);
      if (!turns.length || turns.at(-1).who !== who) turns.push({ who, words: [] });
      turns.at(-1).words.push(word);
    }
  }
  const main = mainOf([...minutes.values()].flat());
  return [...minutes].map(([minute, turns]) => `${heading(minute)}\n${show(turns, main)}`).join('\n\n');
}

// Plain text has no times to go by, so only the names go. "[Name] 10:01:05" and "Name  0:05" are headings of a turn: where
// they are every few lines whatever stands before the time is a name, elsewhere only what looks like one.
function byLine(text) {
  const rows = text.split('\n').map(value => value.trim()).filter(Boolean).map(value => {
    const [, start = '', rest] = /^([[(]?(?:\d+:)?\d{1,2}:\d\d(?:[.,]\d+)?[\])]?\s+(?:[-–]\s+)?)?(.*)$/.exec(value);
    const [, name, time] = /^(.{1,80}?)\s+([[(]?(?:\d+:)?\d{1,2}:\d\d(?:[.,]\d+)?[\])]?)$/.exec(rest) ?? [];
    return { start, rest, name, time, label: name && labelOf(/^[[(]/.test(name) ? name : `${name}:`) };
  });
  const headed = rows.filter(({ label }) => label).length * 4 >= rows.length;
  const groups = rows.map(({ start, rest, name, time, label }) =>
    [label && (headed || label.capitals) ? { voice: name, text: time } : { start, text: rest }]);
  nameless(groups);
  const turns = groups.flat().map(({ who, start = '', text: said }) => ({ who, words: wordsOf(`${start}${said}`) })).filter(({ words }) => words.length);
  return show(turns, mainOf(turns));
}

export function fromTranscript(raw, name = 'The transcript') {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const cues = cuesOf(text);
  const found = cues.length ? byMinute(cues) : /\.txt$/i.test(name) ? byLine(text) : '';
  if (!found) throw new XsiteError('UNREADABLE_FILE', `${name} has no captions in it. It may be empty or damaged.`);
  return found;
}
