// How often a transcript loses words or shows a speaker's name, over made-up lectures written the way that Zoom, Teams,
// YouTube and people write them. TRANSCRIPT=<path> measures another version of core/transcript.js.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { fromTranscript } = await import(process.env.TRANSCRIPT ?? '../core/transcript.js');

// The same numbers every run.
function random(state) {
  return below => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state / 2 ** 32 * below);
  };
}
const LECTURERS = ['Zed Quill', 'Dr. Tove Lindqvist-Ash', 'PIP OXLEY', '龙小明'];
const OTHERS = ['mia vorn', "Rook's iPad", 'Bo', 'Will', 'Mark Page', 'Juno bin Sable (2401234)', 'x_kestrel_x', 'me and my laptop', '2409876', 'Fenn'];
// Before a colon, but nobody's name. The first ones are also spoken about.
const TOPICS = ['Python', 'Java', 'Binary Search', 'Merge Sort', 'HTTP', 'Dynamic Programming', 'Recursion', 'Time Complexity'];
const OPENERS = [...TOPICS, ...('Note,Example,Question 3,Answer,Step 1,Step Two,Part 2,Topic 4,Chapter 2,Week 6,Slide 4,Page 7,Exercise 2,Problem 5,Hint,Exam Tip,' +
  'Warning,Remember,Important,Definition,Theorem,Proof,Case 1,Task 2,Lab 3,Tutorial 2,Quiz 1,Module 3,Lecture 5,Assignment 2,Input,Output,Result,Rule,' +
  'Summary,Conclusion,Reminder,Okay,So,Now,Next,First,Second,Third,Finally,Yes,No,Well,Right,Also,Again,Then,Key Takeaway,Main Point,Big Idea,' +
  'so the answer is,the rule is,in other words,for example,what we need is,if it fails,how it works,this means').split(','), '[Music]', '[Applause]', '[Laughter]'];
const pad = value => String(value).padStart(2, '0');
const time = at => `${pad(Math.floor(at / 3600))}:${pad(Math.floor(at / 60) % 60)}:${pad(at % 60)}`;
const captions = (cues, write) => `WEBVTT\n\n${cues.map((cue, i) => `${i + 1}\n${time(cue.at)}.000 --> ${time(cue.at + 4)}.000\n${write(cue, cues[i - 1], i)}\n`).join('\n')}`;
const colon = ({ name, said }) => `${name}: ${said}`;
const FORMS = {
  'Zoom': cues => captions(cues, (cue, _, i) => i % 40 === 39 ? cue.said : colon(cue)),
  'Zoom, half without names': cues => captions(cues, (cue, before, i) => i % 5 < 2 && before?.name === cue.name ? cue.said : colon(cue)),
  'Teams': cues => captions(cues, ({ name, said }) => `<v ${name}>${said}</v>`),
  'No names': cues => captions(cues, ({ said }) => said),
  'YouTube, rolling': cues => captions(cues, ({ said }, before) => `${before ? `${before.said}\n` : ''}${said}`),
  'YouTube, >> name': cues => captions(cues, (cue, before) => before?.name === cue.name ? cue.said : `>> ${colon(cue)}`),
  'By hand, name at a change': cues => captions(cues, (cue, before) => before?.name === cue.name ? cue.said : colon(cue)),
  'Zoom text': cues => cues.map(({ at, name, said }) => `[${name}] ${time(at)}\n${said}\n`).join('\n'),
  'Teams text': cues => cues.map(({ at, name, said }) => `${name}   ${Math.floor(at / 60)}:${pad(at % 60)}\n${said}\n`).join('\n'),
};

function lecture(next, length, others) {
  let count = 0;
  const lecturer = LECTURERS[next(LECTURERS.length)];
  return Array.from({ length }, (_, i) => {
    const words = Array.from({ length: 4 + next(8) }, () => next(9) ? `w${count++}` : ['will', 'mark', 'big', 'idea', 'step'][next(5)]);
    if (!next(6)) words.splice(1 + next(3), 0, TOPICS[next(TOPICS.length)].replace(/^[A-Z](?=[a-z]+ )|(?<= )[A-Z]/g, letter => letter.toLowerCase()));
    const start = OPENERS[next(3) ? next(OPENERS.length) : next(TOPICS.length)];
    const opener = next(14) ? '' : `${start}${start.startsWith('[') ? '' : ':'} `;
    return { at: i * 5, opener, name: i && !next(9) ? others[next(others.length)] : lecturer, said: opener + words.join(' ') };
  });
}

for (const [form, write] of Object.entries(FORMS)) {
  test(`words lost and names shown: ${form}`, t => {
    const next = random(41);
    const total = { words: 0, lost: 0, openers: 0, openersLost: 0, labels: 0, shown: 0, marked: 0 };
    for (let round = 0; round < 40; round += 1) {
      const cues = lecture(next, round % 4 ? 300 : 12, /hand/.test(form) ? OTHERS.filter(name => !/my/.test(name)) : OTHERS);
      const text = fromTranscript(write(cues), /text$/.test(form) ? 'a transcript.txt' : 'a.vtt');
      const left = new Map();
      for (const word of text.replaceAll('[other speaker]', ' ').split(/\s+/)) left.set(word, (left.get(word) ?? 0) + 1);
      for (const word of cues.flatMap(({ said }) => said.split(' '))) {
        total.words += 1;
        if (left.get(word)) left.set(word, left.get(word) - 1);
        else total.lost += 1;
      }
      for (const { opener, said } of cues.filter(cue => cue.opener)) {
        total.openers += 1;
        if (!text.includes(said.slice(0, opener.length + 3))) total.openersLost += 1;
      }
      if (form === 'No names' || form === 'YouTube, rolling') {
        total.marked += text.split('[other speaker]').length - 1;
        continue;
      }
      for (const name of new Set(cues.map(cue => cue.name))) {
        total.labels += cues.filter(cue => cue.name === name).length;
        total.shown += text.split(new RegExp(`(?<![\\p{L}\\d_])${name.replace(/[.()]/g, '\\$&')}(?![\\p{L}\\d_])`, 'u')).length - 1;
      }
    }
    t.diagnostic(`words lost ${total.lost} of ${total.words}; words before a colon lost ${total.openersLost} of ${total.openers}; names shown ${total.shown} of ${total.labels}${total.marked ? `; marked as another speaker without a reason: ${total.marked}` : ''}`);
    assert.equal(total.shown, 0);
    assert.ok(total.openersLost <= total.openers * 0.1, `${total.openersLost} of ${total.openers} lost`);
  });
}
