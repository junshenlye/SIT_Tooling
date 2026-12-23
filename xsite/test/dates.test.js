// Dates in sentences: what is read, what is refused, and how sure the year is. All sentences are made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { datesIn, dayOf, deadlines, sentences, showDay, timesIn } from '../core/dates.js';

const posted = { at: Date.parse('2026-09-28T02:00:00Z') };
const T1 = { term: { year: 2026, term: 1 } };
const read = (text, about = posted) => datesIn(text, about).map(({ day, end, sure, wrong, old, lastYear }) =>
  [day, ...(end ? [`to ${end}`] : []), ...(sure ? [] : ['assumed']), ...(wrong ? ['wrong weekday'] : []),
    ...(old ? ['old'] : []), ...(lastYear ? ['last year'] : [])].join(' '));

for (const [text, ...expected] of [
  ['Quiz on 5 Oct 2026', '2026-10-05'],
  ['Quiz on Monday, 5th October 2026, 6 pm', '2026-10-05'],
  ['Due: 5 Oct 2026, 2359 hours', '2026-10-05'],
  ['Due 5 Oct 2359', '2026-10-05'],
  ['Due October 5, 2026', '2026-10-05'],
  ['Due by 05/10/2026 or 2026-10-06', '2026-10-05', '2026-10-06'],
  ['Due 23-Nov', '2026-11-23'],
  ['Submit by 5/10', '2026-10-05'],
  // No mark is 15 out of 10, so this can only be a day.
  ['Test 15/10, bring a pen', '2026-10-15'],
  ['Quiz 1: 15/10', '2026-10-15'],
  ['Quiz: 8/10 and test 8/15'],
  ['Quiz 1 15/20'],
  ['The ratio is 15/10'],
  ['The quiz is on 31 Sep 2026'],
  ['The quiz covers half of Unit 2/5 and gives 5/10 marks'],
  ['Students may 5 times submit; version 1.2.26 is due'],
  // Ranges and lists.
  ['Test window 12 to 14 Oct 2026', '2026-10-12 to 2026-10-14'],
  ['Test window 28 Sep – 2 Oct 2026', '2026-09-28 to 2026-10-02'],
  ['Presentations on 12 and 14 Oct', '2026-10-12', '2026-10-14'],
  ['Presentations Oct 12-14', '2026-10-12 to 2026-10-14'],
  // A number that belongs to the word before it.
  ['Quiz 2 - 14 Oct 2026', '2026-10-14'],
  ['Week 5 Oct 12: quiz', '2026-10-12'],
  // Weekdays.
  ['Quiz on Mon 5 Oct', '2026-10-05'],
  ['Quiz on Tue 5 Oct', '2026-10-05 assumed wrong weekday'],
  ['Quiz on 5 Oct 2026 (Tuesday)', '2026-10-05 assumed wrong weekday'],
  ['Lab 5 Oct, Wed 7 Oct', '2026-10-05', '2026-10-07'],
  // Moved.
  ['Quiz 1 has moved from 5 Oct to 12 Oct', '2026-10-05 old', '2026-10-12'],
  ['Quiz 1 has moved to 12 Oct from 5 Oct', '2026-10-12', '2026-10-05 old'],
  ['Quiz 1 is on 12 Oct instead of 5 Oct', '2026-10-12', '2026-10-05 old'],
  // The year comes from when it was written.
  ['Report due 5 Jan', '2027-01-05'],
  ['Report due 1 Sep', '2026-09-01'],
  ['Report due 5 May', '2027-05-05 assumed'],
]) {
  test(`reads "${text}"`, () => assert.deepEqual(read(text), expected));
}

test('in a file the trimester gives the year, and only for its own months', () => {
  assert.deepEqual(read('Quiz 1, 30 Sep', T1), ['2026-09-30']);
  assert.match(read('Quiz 1, 30 Mar', T1)[0], /assumed/);
  assert.deepEqual(read('Quiz 1, 10 Feb', { term: { year: 2026, term: 2 } }), ['2027-02-10']);
  assert.deepEqual(read('Quiz 1, 30 Sep', { near: posted.at }), ['2026-09-30 assumed']);
});

test('a weekday that fits last year marks a file left over from it', () => {
  assert.deepEqual(read('Quiz 1, Tue 30 Sep', T1), ['2025-09-30 assumed last year']);
  assert.deepEqual(read('Quiz 1, Wed 30 Sep', T1), ['2026-09-30']);
});

test('days are days in Singapore', () => {
  assert.equal(dayOf(Date.parse('2026-10-04T15:59:00Z')), '2026-10-04');
  assert.equal(dayOf(Date.parse('2026-10-04T16:00:00Z')), '2026-10-05');
  assert.equal(showDay('2026-10-05'), 'Mon, 5 Oct 2026');
});

test('times in a sentence', () => {
  for (const [text, ...times] of [['at 6 pm', '18:00'], ['23:59PM', '23:59'], ['2359 hours', '23:59'], ['6.45pm to 12 am', '18:45', '00:00'],
    ['9am', '09:00'], ['in 2026'], ['13 pm']]) assert.deepEqual(timesIn(text), times, text);
});

test('only sentences about work count, and a short line takes the one before it along', () => {
  const days = text => deadlines(text, posted).map(({ day, text }) => `${day} ${text}`);
  assert.deepEqual(days('The library closes early. The library was founded on 5 Oct.'), []);
  assert.deepEqual(days('Report 2\n5 Oct 2026'), ['2026-10-05 Report 2 5 Oct 2026']);
  assert.deepEqual(days('Register by 5 Oct.'), ['2026-10-05 Register by 5 Oct.']);
  assert.deepEqual(days('The test is on Sep. 30. Bring a pen.'), ['2026-09-30 The test is on Sep. 30.']);
  assert.equal(deadlines('The quiz on 5 Oct is cancelled.', posted)[0].cancel, true);
  assert.equal(deadlines('There will not be any quiz on 5 Oct.', posted)[0].cancel, true);
  assert.equal(deadlines('The quiz is on 5 Oct.', posted)[0].cancel, false);
  assert.ok(deadlines(`${'word '.repeat(200)} quiz on 5 Oct ${'word '.repeat(200)}`, posted)[0].text.length <= 162);
});

test('under a title that names a test, the line with the date and time counts, and so does any line due at 23:59', () => {
  const days = (text, title) => deadlines(text, posted, title).map(({ day }) => day);
  assert.deepEqual(days('When: Wed 7 October, 4-5pm, hall B.', 'Juggling test'), ['2026-10-07']);
  assert.deepEqual(days('When: Wed 7 October, 4-5pm, hall B.', 'Room change'), []);
  assert.deepEqual(days('The links were updated on 7 October.', 'Juggling test'), []);
  assert.deepEqual(days('second draft: 2 November 2026, 2359 hours', 'Notes'), ['2026-11-02']);
});

function random(seed) {
  let state = seed;
  return below => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state / 2 ** 32 * below);
  };
}

test('rule: a full date is read as that day however it is written, and a wrong weekday never passes', () => {
  const next = random(17);
  const name = (day, options) => new Date(`${day}T00:00:00Z`).toLocaleString('en-GB', { timeZone: 'UTC', ...options });
  for (let round = 0; round < 2000; round += 1) {
    const day = new Date(Date.UTC(2025, 0, 1) + next(1000) * 86_400_000).toISOString().slice(0, 10);
    const [year, month, date] = day.split('-');
    const long = name(day, { month: 'long' });
    const words = [name(day, { month: 'short' }).slice(0, 3), long][next(2)];
    const text = [`${Number(date)} ${words} ${year}`, `${words} ${Number(date)}, ${year}`, day, `${date}/${month}/${year}`][next(4)];
    const right = name(day, { weekday: 'long' });
    const weekday = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][next(7)];
    const [found, ...more] = datesIn(`Quiz ${next(9)} is on ${weekday}, ${text} at 6 pm`, posted);
    assert.deepEqual([found.day, found.sure, more], [day, weekday === right, []], `round ${round}: ${weekday} ${text}`);
  }
});

test('rule: random text never breaks the reading, and every answer is a real day', () => {
  const next = random(23);
  const bits = ['5', '31', 'Oct', 'Feb', '-', 'to', ' ', ' ', ' ', '/', 'Mon', '2026', 'and', ',', '.', '\n', 'quiz', 'from', 'moved', '(', '٣', '6pm'];
  for (let round = 0; round < 3000; round += 1) {
    const text = Array.from({ length: next(25) }, () => bits[next(bits.length)]).join('');
    for (const { day, end } of sentences(text).flatMap(part => datesIn(part, posted))) {
      for (const value of [day, end].filter(Boolean)) assert.equal(new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10), value, text);
      assert.ok(!end || end > day, text);
    }
  }
});

test('a point after a weekday or "p.m." does not end the sentence', () => {
  const days = text => deadlines(text, posted).map(({ day }) => day);
  assert.deepEqual(days('Juggling test (6pm to 8pm on Wed. 7 October). Bring a pencil.'), ['2026-10-07']);
  assert.deepEqual(days('Quiz 1 starts at 6 p.m. on 7 Oct.'), ['2026-10-07']);
});

test('under a title that names work, a line that is labelled as the date counts', () => {
  const days = (text, title) => deadlines(text, posted, title).map(({ day }) => day);
  assert.deepEqual(days('Date: 7 October 2026\nTime: 6 pm\nVenue: hall', 'Quiz 3 details'), ['2026-10-07']);
  assert.deepEqual(days('Details:• Date: This Friday (2 Oct)• Time: 1PM', '[Action Required] Return of kites'), ['2026-10-02']);
  assert.deepEqual(days('Date: 7 October 2026\nTime: 6 pm', 'Concert'), []);
});
