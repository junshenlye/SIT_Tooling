// A reading that was missed is made up: by the server when old lists are read, by the bot when it starts.
// Also what those answers look like. All fakes, made-up names.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';
import { XsiteError } from '../core/config.js';
import { readOverview } from '../core/library.js';
import { writeSnapshot } from '../core/snapshot.js';
import { plain, readJson } from '../core/text.js';
import { createService } from '../server/service.js';
import { createBot } from '../telegram/bot.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = Date.parse('2026-10-05T00:00:00Z');
const PARTS = ['announcements', 'grades', 'assignments', 'quizzes', 'due', 'content'];
const module = () => ({ id: 1, name: 'Networks (Part 1) [A]', unread: 0,
  sections: Object.fromEntries(PARTS.map(part => [part, { state: 'ok', items: [] }])) });

let root, now, started, fail, finish;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sit-catchup-'));
  now = NOW;
  started = 0;
  await writeSnapshot(root, [module()], NOW);
});
// A refresh that is still running is ended first, so that it does not write into a removed folder.
afterEach(async () => {
  fail?.(new XsiteError('PORTAL_UNAVAILABLE', 'Could not reach xSiTe.'));
  await turn();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

const hanging = () => ({ check: async () => ({ state: 'active' }),
  snapshot: () => new Promise((resolve, reject) => { started += 1; finish = resolve; fail = reject; }),
  allForums: async () => ({ failed: [] }), download: async () => [], modules: async () => [] });
const make = (options = {}) => createService({ root, now: () => now, xsite: hanging(), catchUp: true, ...options });
const reads = service => [service.overview(), service.search({ query: 'routing' }), service.activity(),
  service.module({ module: 'networks' }), service.hints({ module: 'networks' })];
// The refresh ends as failed, and is over when the service says so.
const failNow = async service => {
  fail(new XsiteError('PORTAL_UNAVAILABLE', 'Could not reach xSiTe.'));
  while ((await service.status()).state === 'busy') await turn();
};

test('fresh lists and status start nothing', async () => {
  const service = make();
  now += DAY - HOUR;
  await Promise.all(reads(service));
  now += 5 * DAY;
  await service.status();
  await service.health();
  assert.deepEqual(await service.due(), { due: true });
  assert.equal(started, 0);
});

test('old lists answer at once, say they are being read, and start one reading', async () => {
  const service = make();
  now += DAY + HOUR;
  const answers = await Promise.all(reads(service)); // The reading never ends here, and the answers still come.
  assert.ok(answers.every(answer => /^NOTE: xSiTe was last read .*being read now.*No need to refresh/.test(answer)));
  await turn();
  assert.equal(started, 1);
  now += 2 * HOUR; // Still running, so no second one.
  await service.overview();
  await turn();
  assert.equal(started, 1);
});

test('after a reading that failed, the next is an hour later at the earliest', async () => {
  const service = make();
  now += 2 * DAY;
  await service.overview();
  await turn();
  await failNow(service);
  now += HOUR - 1;
  assert.match(await service.overview(), /tell the user/);
  await turn();
  assert.equal(started, 1);
  now += 1;
  assert.match(await service.overview(), /being read now/);
  await turn();
  assert.equal(started, 2);
});

test('unless it is switched on, reading old lists only warns', async () => {
  const service = make({ catchUp: false });
  now += 2 * DAY;
  assert.match(await service.overview(), /tell the user/);
  await turn();
  assert.equal(started, 0);
});

test('it signs in within the usual rules, and not after logout', async () => {
  for (const [expired, attempts] of [[{ signedInAt: 7 }, 1], [undefined, 0]]) {
    let signIns = 0;
    let reading = 0;
    const service = make({ auto: { enabled: async () => true, signIn: async () => { signIns += 1; } },
      xsite: { ...hanging(), snapshot: async () => {
        reading += 1;
        if (reading === 1) throw Object.assign(new XsiteError('LOGIN_REQUIRED', 'Not signed in.'), { expired });
      } } });
    now = NOW + 2 * DAY;
    await service.overview();
    await service.refresh(); // Joins the one that was started.
    assert.equal(signIns, attempts);
  }
});

const bot = xsite => {
  const sent = [];
  const reported = [];
  const made = createBot({ xsite, userId: 1, report: error => reported.push(error.code),
    telegram: async (_, body) => { sent.push(body.text); } });
  return { sent, reported, run: tries => made.catchUp(1, { tries, wait: async () => {} }) };
};
const unreachable = new XsiteError('SERVER_UNREACHABLE', 'The xSiTe server is not answering.');

test('the bot makes up a missed reading once, waiting only for the server to be there', async () => {
  let asked = 0;
  let refreshes = 0;
  const refresh = async () => { refreshes += 1; return { state: 'failed', error: 'PORTAL_UNAVAILABLE', message: 'Down.' }; };
  const late = bot({ refresh, due: async () => { if (++asked < 3) throw unreachable; return { due: true }; } });
  await late.run(5);
  assert.deepEqual([asked, refreshes, late.sent.length], [3, 1, 1]); // A failed reading is said, not repeated.

  const fresh = bot({ refresh, due: async () => ({ due: false }) });
  await fresh.run(5);
  const never = bot({ refresh, due: async () => { throw unreachable; } });
  await never.run(3);
  const broken = bot({ refresh, due: async () => { throw new XsiteError('FAILED', 'No.'); } });
  await broken.run(3);
  assert.equal(refreshes, 1);
  assert.deepEqual([never.reported, broken.reported], [['SERVER_UNREACHABLE'], ['FAILED']]);
});

const xml = '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi><mo>&lt;</mo><mn>12</mn></math>';
const blob = math => JSON.stringify({ version: '1.1', math });
const escaped = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

test('a formula from the equation editor reads as its words', () => {
  const said = xml.replace('<math ', '<math alttext="x squared" ');
  assert.equal(plain({ Text: `Solve ${blob(xml)} now` }), 'Solve x < 12 now');
  assert.equal(plain({ Text: `Solve ${blob(said)} now` }), 'Solve x squared now');
  for (const inside of [blob(xml), escaped(blob(xml)), blob(said).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')]) {
    assert.match(plain({ Html: `<p>Solve ${inside} now</p>` }), /^Solve (x < 12|x squared) now$/);
  }
  assert.equal(plain({ Text: `${blob(xml)} and ${blob(said)}` }), 'x < 12 and x squared');
  assert.equal(plain({ Text: '{"version":"1.1","math":""}' }), '[formula]');
  assert.equal(plain({ Text: 'a math {"version":"2"} stays' }), 'a math {"version":"2"} stays');
});

test('a formula saved by an earlier version is read the same way', async () => {
  const file = join(root, 'forums.json');
  await writeFile(file, JSON.stringify({ text: `See ${blob(xml)}` }));
  assert.deepEqual(await readJson(file), { text: 'See x < 12' });
});

test('the overview names modules without links, also one written before', async () => {
  assert.match(await readOverview(root), /## Modules\n\n- Networks \(Part 1\) \[A\]\n/);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'overview.md'),
    '## Modules\n\n- [Networks (Part 1) [A]](Networks-Part-1-A_1/summary.md)\n- [Maths](Maths_2/summary.md)\n');
  assert.equal(await readOverview(root), '## Modules\n\n- Networks (Part 1) [A]\n- Maths\n');
});
