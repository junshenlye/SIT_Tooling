// The search test set. A search that went wrong for a person is added to CASES, with made-up names, before it is fixed.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { saveFiles } from '../core/download.js';
import { checkFinding, createSearchLog, decay, searchesFor } from '../core/finding.js';
import { createService } from '../server/service.js';
import { createBot } from '../telegram/bot.js';

const DAY = 86_400_000;
// [title on xSiTe, folder, the lecturer's file name if it differs]
const LIBRARY = {
  'INF1103-Programming-2026-27-T1_1': [
    ...[1, 2, 3, 4, 5].map(week => [`INF1103_Week${week}_Lab`, 'Weekly Labs']), ['INF1103_Week8_Lab', 'Weekly Labs', 'INF1103_Week8_Lab06'],
    ['INF1103_Week9_Lab', 'Weekly Labs', 'INF1103_Lab_7_Inheritance'], ['INF1103_Week10_Lab', 'Weekly Labs'],
    ['Week 2_ControlStructures', 'Lectures'], ['Week2_DevOps', 'Lectures'], ['Week_8_ObjectOriented', 'Lectures'], ['Project_Brief_Part 2', 'Project']],
  'INF1102-Systems-2026-27-T1_2': [
    ['lab01_LinuxIntro', 'Weeks 1 - 6 material / Labs'], ['Week3 - What is inside', 'Weeks 1 - 6 material'],
    ['Week6 - File systems', 'Weeks 1 - 6 material'], ['Tut 5 Security', 'Part 2'], ['Quiz on Weeks 2 and 3', 'Part 2']],
  'INF1104-Maths-2026-27-T1_3': [
    ['Tutorial Topic 3 Sets', 'Topic 3'], ['Topic 3 Tutorial Answers', 'Topic 3', 'Topic 6 Tutorial Answers'],
    ['Topic 6 Tutorial Answers', 'Topic 6', 'Topic 9 Tutorial Answers'], ['Formulae Sheet', 'Help']],
};
// [what a person types, the title that must come first, or null when there is nothing]
const CASES = [
  ['week 5 lab', 'Week 5 Lab'], ['w5 lab', 'Week 5 Lab'], ['wk5 lab pls', 'Week 5 Lab'], ['week five lab', 'Week 5 Lab'],
  ['LAB WEEK 5', 'Week 5 Lab'], ['1103 week 5 lab', 'Week 5 Lab'], ['inf1103 week 10', 'Week 10 Lab'], ['week 1 lab', 'Week 1 Lab'],
  ['1103 lab 6', 'Week 8 Lab'], ['1103 lab 7', 'Week 9 Lab'], // The lecturer numbers the labs in the file names.
  ['inf 1103 week 6', null], ['1103 week 6 lab', null], ['1103 week 7', null], ['1103 week 11', null], // Not week 8 with a 6 in its name.
  ['control structures', 'Week 2 Control Structures'], ['controlstructures', 'Week 2 Control Structures'],
  ['devops', 'Week 2 Dev Ops'], ['object oriented lecture', 'Week 8 Object Oriented'], ['project brief', 'Project Brief Part 2'],
  ['week 6', 'Week 6 File systems'], ['1102 week 3', 'Week 3 What is inside'], ['linux', 'lab 01 Linux Intro'], ['1102 lab 1', 'lab 01 Linux Intro'],
  ['tut 5', 'Tut 5 Security'], ['tutorial 3 sets', 'Tutorial Topic 3 Sets'], ['topic 3 tutorial answers', 'Topic 3 Tutorial Answers'],
  ['topic 6 answers', 'Topic 6 Tutorial Answers'], ['formula', 'Formulae Sheet'], ['quantum gravity', null], ['the', null], ['where is it', null],
  ['where is the week 5 lab', 'Week 5 Lab'], ['can you send me the formulae sheet file', 'Formulae Sheet'], ['week 5 lab pdf', 'Week 5 Lab'],
  ['formualae shete', 'Formulae Sheet'], ['tutoral 5 securty', 'Tut 5 Security'], ['controll structures', 'Week 2 Control Structures'],
  ['formulae sheet thingy', 'Formulae Sheet'], ['1103 wek 6 lab', null], ['1103 wek 5 lab', 'Week 5 Lab'], ['1103 zebra 5', null], ['project insurance', null], ['lniux', 'lab 01 Linux Intro'],
];

let root, service, now;
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'sit-finding-'));
  now = Date.parse('2026-10-01T00:00:00Z');
  for (const [name, list] of Object.entries(LIBRARY)) {
    const items = list.map(([title, section], i) => ({ id: i + 1, title, section, type: 'pdf', modified: 'a' }));
    await mkdir(join(root, name));
    await writeFile(join(root, name, 'data.json'), JSON.stringify({ name, taken: now, sections: { content: { state: 'ok', items } } }));
    await saveFiles(join(root, name, 'files'), items, async item => ({ status: 200, bytes: Buffer.from(`${name} ${item.id}`),
      disposition: `filename="${list[item.id - 1][2] ?? item.title}.pdf"` }));
  }
  service = createService({ root, xsite: {}, now: () => now });
});
after(() => rm(root, { recursive: true, force: true }));

for (const [typed, title] of CASES) {
  test(`"${typed}" finds ${title ?? 'nothing'}`, async () => {
    const { files } = await service.find({ query: typed });
    assert.equal(files[0]?.title.replace(/ · PDF$/, '') ?? null, title);
  });
}

test('rule: whatever week is asked for, no answer names another week', async () => {
  for (const code of ['', '1103 ', '1102 ']) {
    for (let week = 1; week <= 14; week += 1) {
      for (const end of ['', ' lab', ' lecture']) {
        const { files } = await service.find({ query: `${code}week ${week}${end}` });
        for (const { title } of files) {
          const own = /^Week (\d+)/.exec(title)?.[1];
          assert.ok(!own || Number(own) === week, `week ${week}${end} gave ${title}`);
        }
      }
    }
  }
});

// Random slips with a fixed seed: a letter left out, doubled, swapped with the next or replaced.
test('rule: one slip in a word still finds the file, and never changes a number', async () => {
  let seed = 5;
  const random = below => Math.floor((seed = seed * 16807 % 2147483647) / 2147483647 * below);
  const all = Object.values(LIBRARY).flat().map(([title]) => title);
  let missed = 0;
  for (let round = 0; round < 400; round += 1) {
    const title = all[random(all.length)];
    const words = title.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z]+|\d+/g);
    const long = words.map((word, i) => i).filter(i => /^[a-z]{5,}$/.test(words[i]));
    if (!long.length) continue;
    const i = long[random(long.length)];
    const word = words[i];
    const at = 1 + random(word.length - 2);
    words[i] = [word.slice(0, at) + word.slice(at + 1), word.slice(0, at) + word[at] + word.slice(at),
      word.slice(0, at) + word[at + 1] + word[at] + word.slice(at + 2), `${word.slice(0, at)}q${word.slice(at + 1)}`][random(4)];
    const { files, taken = '' } = await service.find({ query: words.join(' ') });
    const wanted = title.replace(/[^a-z0-9]/gi, '').toLowerCase();
    if (!files.some(file => file.file.replace(/[^a-z0-9]/gi, '').toLowerCase().startsWith(wanted) ||
      file.title.replace(/[^a-z0-9]/gi, '').toLowerCase().startsWith(wanted.replace(/^inf\d{4}/, '')))) missed += 1;
    if (taken) assert.deepEqual(taken.match(/\d+/g) ?? [], words.join(' ').match(/\d+/g)?.map(number => String(Number(number))) ?? []);
  }
  assert.ok(missed <= 8, `${missed} of 400 were not found`);
});

test('the bot says what it looked for instead', async () => {
  const chat = chatWith();
  await chat.type('formualae shete');
  assert.match(chat.sent.at(-1).text, /Nothing for "formualae shete"\. Closest, for "formulae sheet"/);
});

const press = (update = {}) => ({ callback_query: { id: 'q', from: { id: 1 }, message: { chat: { id: 1, type: 'private' }, message_id: 5 }, ...update } });
const chatWith = () => {
  const sent = [];
  const bot = createBot({ xsite: service, userId: 1, telegram: async (method, body) => { if (method !== 'answerCallbackQuery') sent.push(body); } });
  const rows = () => sent.at(-1).reply_markup.inline_keyboard.flat();
  return { sent, rows, type: text => bot.handle({ message: { text, from: { id: 1 }, chat: { id: 1, type: 'private' }, message_id: 2 } }),
    tap: text => bot.handle(press({ data: rows().find(entry => entry.text.includes(text)).callback_data })) };
};

test('asking for a week that is not there shows the weeks that are, and they work', async () => {
  const chat = chatWith();
  await chat.type('inf 1103 week 6');
  assert.match(chat.sent.at(-1).text, /INF1103 Programming[^]*No file for week 6/);
  assert.deepEqual(chat.rows().map(({ text }) => text), [1, 2, 3, 4, 5, 8, 9, 10].map(week => `week ${week}`));
  await chat.tap('week 8');
  assert.match(chat.sent.at(-1).text, /Week 8 Lab/);
});

test('a tapped answer and a search for nothing are remembered, a possible code is not', async () => {
  const chat = chatWith();
  await chat.type('wk 4 lab');
  await chat.tap('Week 4 Lab');
  await chat.type('zebra crossing');
  await chat.type('zebra 123456');
  const { found, nothing } = await createSearchLog(root).load();
  assert.deepEqual(found.map(({ query, file, place }) => [query, file, place]), [['wk 4 lab', 'INF1103_Week4_Lab.pdf', 0]]);
  assert.ok(nothing.some(({ query }) => query === 'zebra crossing'));
  assert.doesNotMatch(await readFile(join(root, '.searches.json'), 'utf8'), /123456/);
  assert.match(await service.health(), /No checkup yet|Found nothing lately: .*zebra crossing/);
});

// The files and a search that can be made worse on purpose.
const setup = () => {
  const files = Array.from({ length: 40 }, (_, i) => ({ module: 'INF1103-Programming_1', file: `f${i}`, title: `Topic ${i} ${'abcdefgh'[i % 8]}x · PDF` }));
  const state = { broken: 0 };
  const byWords = new Map(files.flatMap(file => searchesFor(file.title, file.module).map(query => [query, file])));
  const rank = query => { const file = byWords.get(query) ?? files.find(entry => entry.file === query); return file && files.indexOf(file) >= state.broken ? [file] : []; };
  return { files, state, rank };
};

test('search getting worse is a problem, also when it happens slowly, and becomes normal after a week', async () => {
  const { files, state, rank } = setup();
  const log = { change: async edit => edit({ found: [] }) };
  let best;
  const day = async (at, broken) => {
    state.broken = broken;
    const result = decay(await checkFinding({ files, rank, log }), best, at * DAY);
    best = result.best;
    return result.problems.join();
  };
  assert.equal(await day(0, 0), '');
  assert.equal(await day(1, 1), ''); // 97.5%
  assert.match(await day(2, 2), /95% of the test searches work, it was 100%/); // A little every day still adds up.
  assert.equal(await day(3, 0), '');
  for (let at = 4; at < 11; at += 1) assert.match(await day(at, 20), /50%/);
  assert.equal(await day(11, 20), '');
  assert.match(await day(12, 30), /it was 50%/);
});

test('a search of your own that stops working is named, for a week', async () => {
  const { files, state, rank } = setup();
  const own = await mkdtemp(join(tmpdir(), 'sit-own-'));
  const log = createSearchLog(own, () => 0);
  await log.found('f3', files[3].module, 'f3', 0);
  await log.found('gone', files[3].module, 'deleted file', 0);
  const lost = async at => (await checkFinding({ files, rank, log, now: at * DAY })).lost.map(({ query }) => query);
  assert.deepEqual(await lost(1), []);
  state.broken = 10;
  assert.deepEqual(await lost(2), ['f3']);
  assert.match(decay({ score: 1, lost: [{ query: 'f3', title: 'Topic 3' }] }, null, 0).problems.join(), /Your search "f3" no longer finds Topic 3/);
  assert.deepEqual(await lost(9), ['f3']);
  assert.deepEqual(await lost(10), []);
  await rm(own, { recursive: true });
});
