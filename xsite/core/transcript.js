// A lecture transcript (VTT, SRT or plain text) as text to read: one block for each minute, without speakers' names.
import { XsiteError } from './config.js';
import { decode } from './text.js';

export const OTHER = '[other speaker]';
export const isTranscript = name => /\.(vtt|srt)$|transcript.*\.txt$/i.test(name ?? '');

const TIME = String.raw`(?:(\d{1,3}):)?(\d{1,4}):(\d{1,2})(?:[.,]\d{1,3})?`;
const TIMING = new RegExp(String.raw`^\s*${TIME}\s*-->\s*${TIME}(?=\s|$)`);
const seconds = (hours, minutes, rest) => Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(rest);
// Only what is known to be a tag: "if x < 5 and y > 3" is speech.
const TAGS = /<\/?(?:[cibus]|ruby|rt)(?:\.[^\s>]*)?>|<\/?(?:v|lang|font)\b[^>]*>|<(?:\d+:)?\d+:\d+(?:[.,]\d+)?>|\{\\[^}]*\}/gi;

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

// Words that stand before a colon in speech, and are nobody's name.
const ORDINARY = new Set(('note notes example examples question questions answer answers step part option topic section chapter week ' +
  'slide slides page figure table exercise problem hint tip warning remember important recall definition theorem proof lemma ' +
  'case task lab tutorial quiz exam test module lecture assignment input output result rule point number reason summary ' +
  'conclusion agenda reminder ok okay so now next first second third finally yes no well right also again then here today ' +
  'music applause laughter laughs silence inaudible noise crosstalk blank_audio').split(' '));
const SPEECH = new Set(('the a an is are was were be that this these it you we they he she i have has if when what how why which because ' +
  'about with from into there so but or not can will would should let\'s here basically okay actually just like then to of for ' +
  'in on and my your our do does say says means called').split(' '));
const JOINING = new Set(['bin', 'binte', 'bte', 'bt', 'de', 'van', 'der', 'den', 'al', 's/o', 'd/o', 'a/l', 'a/p', 'and']);

const keyOf = name => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() || '?';

// "Name: words", ">> Name: words" or "[Name] words", if the start could be a name.
function labelOf(text) {
  const [, boxed, name = boxed, rest] = /^(?:(?:>>+|[-–])\s*)?(?:[[(]([^\])]{1,80})[\])]\s*[:：]?|([^:：]{1,80})[:：](?=\s|\p{L}|$))\s*(.*)$/u.exec(text) ?? [];
  if (!name) return null;
  const parts = name.replace(/\([^)]*\)/g, ' ').split(/\s+/).map(part => part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean);
  if (parts.length > 10 || (parts.length && parts.every(part => /^(\d{1,4}|\p{L})$/u.test(part) || ORDINARY.has(part.toLowerCase())))) return null;
  return { name: keyOf(name), rest, boxed: Boolean(boxed), change: text.startsWith('>>'),
    capitals: parts.every(part => /^[\p{Lu}\p{Lo}\d]/u.test(part) || JOINING.has(part)), speech: parts.some(part => SPEECH.has(part.toLowerCase())) };
}

// Takes the names off. `groups` holds the lines of each cue as { voice, text }; each line gets a `who`, which is only
// for telling speakers apart. Better to lose a word before a colon than to show a name.
function nameless(groups) {
  const lines = groups.flat();
  const times = new Map();
  for (const entry of lines) {
    entry.label = labelOf(entry.text);
    if (entry.label) times.set(entry.label.name, (times.get(entry.label.name) ?? 0) + 1);
  }
  const named = groups.filter(group => group.some(({ label }) => label && !label.boxed)).length * 2 >= groups.length ||
    lines.some(({ label }) => label?.capitals && times.get(label.name) > 1);
  for (const entry of lines) {
    const { label } = entry;
    if (label && !label.capitals && (label.speech || label.boxed || !(named || label.change || times.get(label.name) > 1))) entry.label = null;
  }
  // A line without a name goes on with the speaker before it, if this file names its speakers at all.
  const goesOn = named || lines.some(({ voice, label }) => voice || (label && (!label.rest || label.change || times.get(label.name) > 1)));
  let who;
  for (const entry of lines) {
    const own = entry.voice ? keyOf(entry.voice) : entry.label?.name;
    if (own || goesOn) who = own ?? who;
    entry.who = own ?? (goesOn ? who : undefined);
    if (entry.label) entry.text = entry.label.rest;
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

// Plain text has no times to go by, so only the names go. "[Name] 10:01:05" and "Name  0:05" are headings of a turn.
function byLine(text) {
  const groups = text.split('\n').map(value => value.trim()).filter(Boolean).map(value => {
    const [, start = '', rest] = /^([[(]?(?:\d+:)?\d{1,2}:\d\d(?:[.,]\d+)?[\])]?\s+(?:[-–]\s+)?)?(.*)$/.exec(value);
    const [, name, time] = /^(.{1,80}?)\s+([[(]?(?:\d+:)?\d{1,2}:\d\d(?:[.,]\d+)?[\])]?)$/.exec(rest) ?? [];
    const heads = name && labelOf(/^[[(]/.test(name) ? name : `${name}:`)?.capitals;
    return [heads ? { voice: name, text: time } : { start, text: rest }];
  });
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
