// Finds dates in sentences that people wrote. Days are written as "2026-10-05" and are days in Singapore.
import { line } from './text.js';

const DAY = 86_400_000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b\\.?';
const DATE = '(0?[1-9]|[12]\\d|3[01])(?:\\s?(?:st|nd|rd|th))?';
const JOIN = '\\s*(-|–|—|to|until|and|&)\\s*';
const YEAR = '(?:[\\s,-]{1,3}(20\\d\\d)(?!\\d|\\s*(?:hrs?|hours?|h)\\b))?';
const DAY_FIRST = new RegExp(`(?<![\\w.:/])(?:${DATE}${JOIN})?${DATE}(?:[\\s-]|of)*${MONTH}${YEAR}`, 'gi');
const MONTH_FIRST = new RegExp(`(?<!\\w)${MONTH}\\s+${DATE}(?:${JOIN}${DATE}(?!\\s*${MONTH}))?(?![\\d/]|[:.]\\d|\\s?[ap]\\.?m\\b)${YEAR}`, 'gi');
const ISO = /(?<!\d)(20\d\d)-(\d\d)-(\d\d)(?!\d)/g;
const NUMBERS = /(?<![\d/.-])(\d{1,2})([/.-])(\d{1,2})(?:\2(20\d\d|\d\d))?(?![\d/])/g;
const WEEKDAY = '(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:s|nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)';
const WEEKDAY_BEFORE = new RegExp(`\\b${WEEKDAY}[\\s,.(]*(?:the\\s+)?$`, 'i');
const WEEKDAY_AFTER = new RegExp(`^\\s*[,(]*\\s*${WEEKDAY}\\b(?![\\s,.]*(?:the\\s+)?(?:\\d|${MONTH}\\s*\\d))`, 'i');
// "Quiz 2 - 14 Oct": the 2 belongs to the quiz.
const COUNTED = /(?:\b(?:weeks?|wks?|quiz(?:zes)?|labs?|topics?|parts?|tests?|assignments?|projects?|tutorials?|lectures?|units?|chapters?|sections?|groups?|sessions?|lessons?|phases?|no\.?|ca)|#)\s*$/i;
const MOVED = /\b(moved|moving|postponed|rescheduled|changed|shifted|brought forward|delayed)\b/i;
const NOT_NOW = /\b(instead of|rather than|originally|previously|no longer|not on)\b[^\d]{0,25}$/i;

export const dayOf = at => new Date(at + 8 * 3_600_000).toISOString().slice(0, 10);
export const startOf = day => Date.parse(`${day}T00:00:00+08:00`);
export const showDay = day => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-SG',
  { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

// The day, or null when there is none, such as 31 September.
function real(year, month, date) {
  const at = new Date(Date.UTC(year, month, date));
  return at.getUTCMonth() === month && at.getUTCDate() === date ? at.toISOString().slice(0, 10) : null;
}
const weekdayOf = day => new Date(`${day}T00:00:00Z`).getUTCDay();
const nearest = (month, date, to) => [-1, 0, 1].map(more => real(new Date(to).getUTCFullYear() + more, month, date)).filter(Boolean)
  .sort((a, b) => Math.abs(Date.parse(a) - to) - Math.abs(Date.parse(b) - to))[0] ?? null;

// The middle of a trimester. The first starts in September, the second in January, the third in May.
const middle = ({ year, term }) => Date.UTC(year, 9, 23) + (term - 1) * 124 * DAY;

// Gives a date without a year the year that fits when it was written: `at`, when it was posted, or `term`, the trimester
// of its module. `near` is only a guess. `sure` is false when the year was assumed or the weekday does not fit.
function settle({ year, month, date, weekday }, { at, term, near }) {
  const fits = day => weekday === undefined || weekdayOf(day) === weekday;
  if (year) {
    const day = real(year, month, date);
    return day && { day, sure: fits(day), ...(!fits(day) && { wrong: true }) };
  }
  // What is announced lies ahead, or not long ago.
  const about = at !== undefined ? at + 120 * DAY : term?.term ? middle(term) : near;
  const day = nearest(month, date, about);
  if (!day) return null;
  const away = (Date.parse(day) - about) / DAY;
  if (fits(day)) {
    return { day, sure: at !== undefined ? away > -180 && away < 30 : term?.term ? Math.abs(away) < 80 : weekday !== undefined };
  }
  const before = at === undefined && real(Number(day.slice(0, 4)) - 1, month, date);
  return before && fits(before) ? { day: before, sure: false, lastYear: true } : { day, sure: false, wrong: true };
}

// Every date in one sentence, in order: { day, end, sure, wrong, old, lastYear, from, to }. `end` closes a range, `old`
// is a day that something was moved away from, and `from` and `to` are places in the text.
export function datesIn(text, about = {}) {
  const found = [];
  const monthOf = word => MONTHS.indexOf(word.toLowerCase().slice(0, 3));
  const free = (from, to) => found.every(entry => to <= entry.from || from >= entry.to);
  const add = (from, to, parts) => { if (free(from, to)) found.push({ from, to, ...parts }); };
  // "you may 5 times" is not a date.
  const isMonth = word => !/^(may|mar)$/.test(word);

  for (const m of text.matchAll(ISO)) add(m.index, m.index + m[0].length, { year: Number(m[1]), month: m[2] - 1, date: Number(m[3]) });
  const monthFirst = [...text.matchAll(MONTH_FIRST)].filter(m => isMonth(m[1]));
  for (const m of text.matchAll(DAY_FIRST)) {
    let [, first, join, second, word, year] = m;
    if (!isMonth(word)) continue;
    const counted = COUNTED.test(text.slice(Math.max(0, m.index - 15), m.index));
    // "Week 5 Oct 12" is 12 October.
    if (counted && !first && monthFirst.some(other => other.index > m.index && other.index < m.index + m[0].length)) continue;
    if (counted || Number(first) >= Number(second)) first = undefined;
    const from = first || !m[1] ? m.index : m.index + m[0].indexOf(second, m[1].length);
    const both = { month: monthOf(word), ...(year && { year: Number(year) }) };
    if (first && /and|&/i.test(join)) {
      const split = m.index + m[0].indexOf(join);
      add(from, split, { ...both, date: Number(first) });
      add(split, m.index + m[0].length, { ...both, date: Number(second) });
    } else add(from, m.index + m[0].length, { ...both, date: Number(first ?? second), ...(first && { last: Number(second) }) });
  }
  for (const m of monthFirst) {
    const [, word, first, join, second, , year] = m;
    const both = { month: monthOf(word), ...(year && { year: Number(year) }) };
    const range = Number(second) > Number(first);
    if (range && /and|&/i.test(join)) {
      const split = m.index + m[0].indexOf(join, word.length + 1);
      add(m.index, split, { ...both, date: Number(first) });
      add(split, m.index + m[0].length, { ...both, date: Number(second) });
    } else add(m.index, m.index + m[0].length, { ...both, date: Number(first), ...(range && { last: Number(second) }) });
  }
  for (const m of text.matchAll(NUMBERS)) {
    const [, first, sign, second, year] = m;
    const before = text.slice(Math.max(0, m.index - 16), m.index);
    // Without a year "3/4" is a date only after a word that asks for one, and "1.2.26" is a version. "Test 15/10" is one
    // too, as no mark is 15 out of 10.
    const asked = /\b(on|by|before|due|until|till)[:\s]*$/i.test(before) || WEEKDAY_BEFORE.test(before) ||
      (Number(first) > 12 && Number(second) <= 12 && /\b(quiz|test|exam|deadline|presentation)(\s*\d)?\s*[:(–-]?\s*$/i.test(before));
    if (year ? year.length === 2 && sign !== '/' : sign !== '/' || !asked) continue;
    const [date, month] = Number(second) > 12 ? [second, first] : [first, second];
    if (Number(month) > 12) continue;
    add(m.index, m.index + m[0].length, { month: month - 1, date: Number(date), ...(year && { year: Number(year.length === 2 ? `20${year}` : year) }) });
  }

  found.sort((a, b) => a.from - b.from);
  const days = [];
  for (const [i, entry] of found.entries()) {
    const before = text.slice(i ? found[i - 1].to : 0, entry.from);
    const after = text.slice(entry.to, found[i + 1]?.from);
    const named = (WEEKDAY_BEFORE.exec(before) ?? WEEKDAY_AFTER.exec(text.slice(entry.to)))?.[1];
    // "28 Sep to 2 Oct 2026": the year is said once.
    const year = entry.year ?? (/^\W*(to|until|and|&|-|–|—)\W*(\w+\W+)?$/i.test(after) ? found[i + 1]?.year : undefined);
    const weekday = named && (/^[A-Z(]/.test(named) || named.length > 3) ? WEEKDAYS.indexOf(named.toLowerCase().slice(0, 3)) : undefined;
    const day = settle({ ...entry, year, weekday }, about);
    if (!day) continue;
    const end = entry.last && real(Number(day.day.slice(0, 4)), entry.month, entry.last);
    const old = NOT_NOW.test(before) || (MOVED.test(text) && /\bfrom\W*(\w+\W+)?$/i.test(before));
    const last = days.at(-1);
    // Two dates with "to" between them are one range, unless something was moved from the first to the second.
    if (last && !last.old && !last.end && day.day > last.day && new RegExp(`^\\W*(\\(?${WEEKDAY}\\)?)?\\W*(-|–|—|to|until|till)\\W*${WEEKDAY}?\\W*$`, 'i').test(before)) {
      Object.assign(last, { end: day.day, to: entry.to, sure: last.sure && day.sure });
      continue;
    }
    days.push({ ...day, ...(end && { end }), ...(old && { old }), from: entry.from, to: entry.to });
  }
  return days;
}

// Clock times as "18:00".
export function timesIn(text) {
  return [...text.matchAll(/(?<![\d.:/])(?:(\d{1,2})(?:[:.](\d\d))?\s?([ap])\.?m\b|(\d{1,2}):(\d\d)(?!\d)|(\d\d)(\d\d)\s?(?:hrs?|hours?|h)\b)/gi)].flatMap(m => {
    const minutes = Number(m[2] ?? m[5] ?? m[7] ?? 0);
    let hours = Number(m[1] ?? m[4] ?? m[6]);
    // "23:59PM" is written often enough.
    if (m[3] && hours > 12 && !m[2]) return [];
    if (m[3] && hours <= 12) hours = hours % 12 + (m[3].toLowerCase() === 'p' ? 12 : 0);
    return hours < 24 && minutes < 60 ? [`${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`] : [];
  });
}

const ENDS = new RegExp(`(?<=[.!?])(?<!\\b(?:${MONTHS.join('|')}|sept|sun|mon|tues?|wed|thu(?:rs?)?|fri|sat|[ap]\\.m|no|approx|prof|dr|mr|ms|mdm|e\\.g|i\\.e)\\.)\\s+|\\n+|(?=[•▪●])`, 'i');
export const sentences = text => String(text ?? '').split(ENDS).map(line).filter(Boolean);

const WORK = /\b(due|deadlines?|submi(t|ts|tted|tting|ssions?)|quiz(zes)?|tests?|exams?|examinations?|assessments?|assignments?|presentations?|projects?|reports?|hand(ed)?[- ]in|clos(es|ing) (on|date)|mid-?terms?|practicals?|viva|cut-?off)\b/i;
// The kinds of work a text speaks of, to tell the quiz on a day from the report on the same day.
export const topics = text => new Set(String(text).toLowerCase().match(/quiz|\btest|exam|assess|assignment|presentation|project|report|proposal|tutorial|\blab|essay|viva|practical|survey|evaluation/g) ?? []);
const TEST = /\b(quiz(zes)?|tests?|exams?|assessments?|presentations?|viva)\b/i;
// A quiz, a presentation and a report on one day are three things to do. An assignment is often called an assessment.
export const kindOf = text => /\b(quiz(zes)?|tests?|exam(ination)?s?|mid-?terms?|practicals?)\b/i.test(text) ? 'test' :
  /\b(presentations?|viva)\b/i.test(text) ? 'talk' : 'work';
// "Quiz 2" and "Quizzes 4 and 5" as { word, from, to }.
const NUMBERED = new RegExp(`\\b(quiz|test|exam|lab|report|assignment|project|part|tutorial|topic)(?:zes|s)?\\s*#?(\\d+)(?:(?:\\s*(?:,|and|&|to|-|–)\\s*)+(\\d+)\\b(?!\\s*${MONTH}))*`, 'gi');
const numbered = text => [...String(text).matchAll(NUMBERED)].map(([, word, from, to = from]) => ({ word: word.toLowerCase(), from: Number(from), to: Number(to) }));
const meet = (a, b) => a.word === b.word && a.from <= b.to && b.from <= a.to;
export const sameNumber = (a, b) => numbered(a).some(one => numbered(b).some(other => meet(one, other)));
export const otherNumber = (a, b) => numbered(a).some(one => numbered(b).some(({ word }) => word === one.word) && !numbered(b).some(other => meet(one, other)));
const BY = /\b(by|before|until|no later than|latest)\W*(\w+\W+)?$/i;
const CANCEL = /\b(cancel+ed|cancellation|postponed|rescheduled|called off|brought forward)\b|\b(quiz|test|exam|assessment|deadline|presentation|submission)s?\b[^.]{0,60}\b(moved|shifted|changed|extended|will not (be|take))\b|\b(no|not (be )?(any|a)) (more )?(quiz|test|exam|assessment|submission)/i;
export const saysChanged = text => CANCEL.test(text) || MOVED.test(text);
// What a sentence needs to hold a date at all. Most do not, so this saves nearly all of the work.
const HINT = new RegExp(`\\d[/.-]\\d|\\d.{0,8}(${MONTHS.join('|')})|(${MONTHS.join('|')})[a-z]*\\.?\\s+\\d`, 'i');
const LONG = 160;

// The part of a sentence around a date.
export function excerpt(text, from = 0, most = LONG) {
  if (text.length <= most) return text;
  const start = Math.max(0, Math.min(from - Math.floor(most * 0.6), text.length - most));
  return `${start ? '…' : ''}${text.slice(start, start + most).trim()}${start + most < text.length ? '…' : ''}`.toWellFormed();
}

// A line that is little more than a date says nothing without the line before it. "4 2 Sep Knots" is a row of a table.
function alone(part, about) {
  const [date] = part.length < 60 && !WORK.test(part) ? datesIn(part, about) : [];
  return Boolean(date) && !/[\d•▪●]/.test(part.slice(0, date.from)) && part.length - (date.to - date.from) < 25;
}

// The dates in a text that stand with a word about work: as `datesIn`, with the sentence as `text`. `cancel` means that
// the sentence says something was moved or will not happen. `title` is what the text is about: under "Juggling test" the
// line "When: 7 October, 4 pm" is about the test.
export function deadlines(text, about, title = '') {
  const found = [];
  const test = TEST.test(title);
  const named = test || WORK.test(title) || /\baction required\b/i.test(title);
  let before = '';
  for (const part of sentences(text)) {
    if (!HINT.test(part)) { before = part; continue; }
    const broken = before && before.length < 100 && !/[.!?]$/.test(before) && (/^[a-z]/.test(part) || alone(part, about));
    const whole = broken ? `${before} ${part}` : part;
    const skip = whole.length - part.length;
    before = part;
    const dates = datesIn(whole, about);
    for (const date of dates) {
      const lead = whole.slice(0, date.from);
      if (date.to <= skip) continue;
      const times = timesIn(whole);
      if (!WORK.test(whole) && !BY.test(lead) && !times.includes('23:59') && !(test && times.length) &&
        !(named && /\b(dates?|when)\s*[:–-][^.]*$/i.test(lead))) continue;
      // "Moved to 12 October": that day itself is not in doubt.
      found.push({ ...date, text: excerpt(whole, date.from), brief: excerpt(whole, date.from, 80),
        cancel: CANCEL.test(whole) && !dates.some(({ old }) => old) && !/\bto\W*(\w+\W+)?$/i.test(lead) });
    }
  }
  return found;
}
