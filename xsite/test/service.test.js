// The server, drafts, file text and the bot, with a made-up snapshot and a fake xSiTe. Nothing is real.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { createClient } from '../client/index.js';
import { XsiteError } from '../core/config.js';
import { createDrafts } from '../core/drafts.js';
import { sendReply } from '../core/post.js';
import { createHttpServer } from '../server/http.js';
import { createService } from '../server/service.js';
import { createBot, untilHour } from '../telegram/bot.js';

const NOW = Date.parse('2026-10-01T00:00:00Z');
let directory;
let root;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'sit-service-'));
  root = join(directory, 'snapshot');
  const folder = join(root, 'Networks_77');
  await mkdir(join(folder, 'files'), { recursive: true });
  const section = items => ({ state: 'ok', items });
  await writeFile(join(folder, 'data.json'), JSON.stringify({ taken: NOW, id: 77, name: 'Networks', sections: {
    assignments: section([{ id: 1, title: 'Lab 2', due: '2026-10-05T00:00:00Z', submitted: false },
      { id: 2, title: 'Lab 1', due: '2026-09-28T00:00:00Z', submitted: false },
      { id: 3, title: 'Done', due: '2026-10-06T00:00:00Z', submitted: true }]),
    quizzes: section([]), due: section([]) } }));
  const post = (id, parent, author, extra) => ({ id, thread: 10, parent, subject: id === 10 ? 'Week 3' : '',
    author, posted: '2026-09-30T00:00:00Z', unread: false, text: 'hello', mine: false, ...extra });
  await writeFile(join(folder, 'forums.json'), JSON.stringify({ state: 'ok', name: 'Networks', taken: NOW, topics: [
    { id: 5, forumId: 4, forum: 'F', title: 'Questions', mustPost: false, state: 'ok',
      posts: [post(10, null, 'Ann'), post(11, 10, 'Me', { mine: true }), post(12, 11, 'Bo', { new: true })] },
    { id: 6, forumId: 4, forum: 'F', title: 'Introductions', mustPost: true, state: 'ok', posts: [] }] }));
  await writeFile(join(folder, 'files', 'brief.docx'), zipSync({
    'word/document.xml': strToU8('<w:p><w:t>Build a &amp; test</w:t></w:p><w:p><w:t>Second</w:t></w:p>') }));
  await writeFile(join(folder, 'files', 'slides.pptx'), zipSync({
    'ppt/slides/slide1.xml': strToU8('<a:p><a:t>Routing</a:t></a:p>') }));
});
after(() => rm(directory, { recursive: true, force: true }));

const make = (xsite = {}, name = 'drafts.json') => createService({ xsite, root, now: () => NOW,
  drafts: createDrafts({ file: join(directory, name) }), patience: 50 });

test('tasks lists what is unfinished, ahead and just past', async () => {
  const text = await make().tasks();
  assert.match(text, /## Coming up\n\n- .*Lab 2 \(Networks, assignment\)/);
  assert.match(text, /## Past due[\s\S]*Lab 1/);
  assert.doesNotMatch(text, /Done/);
});

test('forum activity shows replies to you and topics that need a post', async () => {
  const text = await make().activity();
  assert.match(text, /Bo replied to you/);
  assert.match(text, /must\n\n- Networks \/ Introductions/);
});

test('reads the text in Word and PowerPoint files, only ones that are listed', async () => {
  const service = make();
  assert.match(await service.read({ module: 'networks', file: 'brief' }), /Build a & test\nSecond/);
  assert.match(await service.read({ module: 'networks', file: 'slides.pptx' }), /--- slide 1 ---\nRouting/);
  await assert.rejects(service.read({ module: 'networks', file: '../data.json' }), { code: 'NO_SUCH_FILE' });
});

test('a draft is posted once, and a doubtful result is never retried', async () => {
  const sent = [];
  let outcome = () => ({ postId: 99 });
  const service = make({ reply: async draft => { sent.push(draft); return outcome(); } }, 'post.json');
  const draft = await service.draft({ module: 'networks', thread: 10, post: 12, text: 'Thanks' });
  assert.deepEqual([draft.parent, draft.forumId, draft.topicId, draft.moduleId, draft.subject],
    [12, 4, 5, '77', 'Re: Week 3']);
  assert.equal(sent.length, 0);
  assert.deepEqual(await service.post({ id: draft.id }), { state: 'posted', postId: 99 });
  await assert.rejects(service.post({ id: draft.id }), { code: 'NO_SUCH_DRAFT' });

  const second = await service.draft({ module: 'networks', thread: 10, text: 'Again' });
  outcome = () => { throw new XsiteError('NOT_SENT', 'no token'); };
  await assert.rejects(service.post({ id: second.id }), { code: 'NOT_SENT' });
  outcome = () => { throw new XsiteError('UNKNOWN_OUTCOME', 'dropped'); };
  await assert.rejects(service.post({ id: second.id }), { code: 'UNKNOWN_OUTCOME' });
  await assert.rejects(service.post({ id: second.id }), { code: 'NO_SUCH_DRAFT' });
  assert.equal(sent.length, 3);
  assert.equal((await service.drafts())[0].state, 'unknown');
});

test('the reply request carries the token, and its answer is judged carefully', async () => {
  const draft = { moduleId: '77', forumId: 4, topicId: 5, parent: 12, subject: 'Re: x', text: 'hi' };
  let seen;
  const page = status => ({ evaluate: async (_, argument) => { seen = argument; return { status, id: 1 }; } });
  assert.deepEqual(await sendReply(page(200), '/d2l/api/le/1.90', draft), { postId: 1 });
  assert.equal(seen.url, '/d2l/api/le/1.90/77/discussions/forums/4/topics/5/posts/');
  assert.deepEqual(JSON.parse(seen.body), { ParentPostId: 12, Subject: 'Re: x',
    Message: { Content: 'hi', Type: 'Text' }, IsAnonymous: false });
  await assert.rejects(sendReply(page(-1), '', draft), { code: 'NOT_SENT' });
  await assert.rejects(sendReply(page(403), '', draft), { code: 'REFUSED' });
  await assert.rejects(sendReply(page(500), '', draft), { code: 'UNKNOWN_OUTCOME' });
  await assert.rejects(sendReply(page(0), '', draft), { code: 'UNKNOWN_OUTCOME' });
});

test('signing in asks for the code and passes it on once', async () => {
  const codes = [];
  const service = make({ login: async ({ askCode, say }) => {
    say('Enter the code from your app');
    codes.push(await askCode());
  } });
  assert.deepEqual(await service.login(), { state: 'code_needed', message: 'Enter the code from your app' });
  assert.deepEqual(await service.code({ code: '123456' }), { state: 'signed_in' });
  assert.deepEqual(codes, ['123456']);
  await assert.rejects(service.code({ code: '1' }), { code: 'NO_CODE_WANTED' });
});

test('a long refresh answers "running" instead of holding the caller', async () => {
  let finish;
  const service = make({ snapshot: () => new Promise(resolve => { finish = resolve; }),
    allForums: async () => ({ failed: [] }), check: async () => ({ state: 'active' }) });
  assert.deepEqual(await service.refresh(), { state: 'running' });
  assert.equal((await service.status()).state, 'busy');
  finish();
  assert.equal((await service.refresh()).state === 'failed', false);
});

test('only the owner token can sign in or post', async t => {
  const server = createHttpServer({ service: make({}, 'http.json'), token: 't'.repeat(32), ownerToken: 'o'.repeat(32) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const model = createClient({ url, token: 't'.repeat(32) });
  assert.match(await model.tasks(), /Lab 2/);
  for (const route of ['login', 'code', 'post', 'discard']) {
    await assert.rejects(model[route]({}), { code: 'OWNER_ONLY' });
  }
  await assert.rejects(createClient({ url, token: 'x'.repeat(32) }).tasks(), { code: 'UNAUTHORIZED' });
  const owner = createClient({ url, token: 't'.repeat(32), ownerToken: 'o'.repeat(32) });
  await assert.rejects(owner.post({ id: 'none' }), { code: 'NO_SUCH_DRAFT' });
});

test('the bot answers only its owner, posts on the second tap and takes a code', async () => {
  const sent = [];
  const calls = [];
  const xsite = { drafts: async () => [{ id: 'd1', state: 'draft', module: 'M', topic: 'T', to: 'Ann',
    subject: 'Re: x', text: 'body' }], post: async input => calls.push(['post', input.id]),
    login: async () => ({ state: 'code_needed', message: 'Code?' }), code: async input => calls.push(['code', input.code]) };
  const bot = createBot({ telegram: async (method, body) => { sent.push([method, body]); }, xsite, userId: 1 });
  const chat = { id: 1, type: 'private' };
  const text = (value, from = 1) => bot.handle({ message: { text: value, chat, from: { id: from }, message_id: 2 } });
  const tap = data => bot.handle({ callback_query: { id: 'q', data, from: { id: 1 }, message: { chat } } });
  await text('/drafts', 2);
  assert.equal(sent.length, 0);
  await text('/drafts');
  assert.match(sent.at(-1)[1].text, /body/);
  await tap('ask|d1');
  assert.equal(calls.length, 0);
  await tap('post|d1');
  assert.deepEqual(calls, [['post', 'd1']]);
  await text('123456');
  assert.equal(calls.length, 1);
  await text('/signin');
  await text('123456');
  assert.deepEqual(calls.at(-1), ['code', '123456']);
  assert.ok(sent.some(([method]) => method === 'deleteMessage'));
});

test('the morning message waits for the reading to finish', async () => {
  const sent = [];
  const states = [{ state: 'busy' }, { state: 'active', last: { state: 'done', failedForums: [] } }];
  const xsite = { refresh: async () => ({ state: 'running' }), status: async () => states.shift(),
    tasks: async () => `tasks, ${states.length} checks left`, activity: async () => 'forums', drafts: async () => [] };
  const bot = createBot({ telegram: async (_, body) => { sent.push(body.text); }, xsite, userId: 1,
    pause: async () => {} });
  await bot.digest(1);
  assert.deepEqual(sent, ['Read xSiTe.', 'tasks, 0 checks left', 'forums']);
});

test('lists modules by name', async () => {
  assert.deepEqual(await make().modules(), ['Networks']);
});

test('the digest hour is Singapore time', () => {
  assert.equal(untilHour(8, Date.parse('2026-10-01T23:00:00Z')), 3_600_000);
  assert.equal(untilHour(8, Date.parse('2026-10-02T00:00:00Z')), 86_400_000);
});
