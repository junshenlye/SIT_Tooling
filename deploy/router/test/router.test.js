import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMMANDS, HELP, createRouter, route } from '../router.js';

const message = (text, from = 7, type = 'private') => ({ message: { text, from: { id: from }, chat: { id: from, type } } });
const tap = (data, from = 7) => ({ callback_query: { id: 'c', data, from: { id: from },
  message: { chat: { id: 7, type: 'private' } } } });

test('commands go to the bot that owns them', () => {
  for (const c of ['book', 'room', 'badminton', 'pool', 'tennis', 'sports', 'booking', 'bookings']) {
    assert.equal(route(message(`/${c}`)), 'rbs', c);
  }
  for (const c of ['todo', 'files', 'xsite', 'clear']) {
    assert.equal(route(message(`/${c}@SomeBot`)), 'xsite', c);
  }
  for (const text of ['/start', '/nonsense', '/tasks', '/forums', '/drafts', '']) assert.equal(route(message(text)), 'help', text);
});

test('buttons go back to the bot that drew them', () => {
  for (const d of ['refresh', 'signin', 'files', 'list|saved', 'mod|1', 'cat|3', 'get|2', 'down|1', 'pick|1', 'older', 'hearts', 'heart|1', 'todo', 'tick|1', 'ticked']) {
    assert.equal(route(tap(d)), 'xsite', d);
  }
  for (const d of ['menu', 'my', 'm|room', 'g|sports', 'd|2026-12-20', 'b|x|y|z', 'z|1', 'x']) {
    assert.equal(route(tap(d)), 'rbs', d);
  }
});

test('plain words look for a file', () => {
  assert.equal(route(message('week 5 lab')), 'xsite');
});

test('a sign-in code goes only to xSiTe', () => {
  assert.equal(route(message('123456')), 'xsite');
  assert.equal(route(message('123 456')), 'xsite');
});

test('the menu and help list every command', () => {
  assert.equal(COMMANDS.length, 11);
  for (const { command } of COMMANDS) assert.ok(HELP.includes(`/${command}`), command);
});

function setup(fail = false) {
  const sent = [], forwarded = [], errors = [];
  const handle = createRouter({ userId: 7, report: e => errors.push(e.message),
    telegram: async (method, body) => { sent.push({ method, ...body }); },
    forward: async (to, update) => { forwarded.push({ to, update }); if (fail) throw new Error('down'); } });
  return { handle, sent, forwarded, errors };
}

test('strangers and group chats get nothing', async () => {
  const s = setup();
  await s.handle(message('/book', 8));
  await s.handle(message('/book', 7, 'group'));
  await s.handle(tap('b|x', 8));
  assert.deepEqual([s.sent, s.forwarded], [[], []]);
});

test('/start is answered by the router', async () => {
  const s = setup();
  await s.handle(message('/start'));
  assert.equal(s.sent[0].text, HELP);
  assert.equal(s.forwarded.length, 0);
});

test('a failed hand-over is tried once, reported, and does not log the message', async () => {
  const s = setup(true);
  await s.handle(message('987654'));
  assert.equal(s.forwarded.length, 1);
  assert.match(s.sent[0].text, /xSiTe part is not answering/);
  assert.ok(!s.errors.join().includes('987654'));
});

test('a file that is sent goes to xSiTe, with or without a caption, and only from the owner', async () => {
  const file = (from, type, caption) => ({ message: { caption, document: { file_id: 'f', file_name: 'a.vtt' }, from: { id: from }, chat: { id: from, type } } });
  assert.equal(route(file(7, 'private', '1103 week 5 lecture')), 'xsite');
  assert.equal(route(file(7, 'private', '/book')), 'xsite');
  for (const d of ['addto|1', 'unadd|1']) assert.equal(route(tap(d)), 'xsite', d);
  const s = setup();
  await s.handle(file(8, 'private'));
  await s.handle(file(7, 'group'));
  assert.deepEqual([s.sent, s.forwarded], [[], []]);
  await s.handle(file(7, 'private'));
  assert.equal(s.forwarded[0].to, 'xsite');
});
