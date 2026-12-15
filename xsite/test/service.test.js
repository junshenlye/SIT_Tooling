// The server and the bot, with a fake xSiTe. Nothing is real.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClient } from '../client/index.js';
import { createHttpServer } from '../server/http.js';
import { createService } from '../server/service.js';
import { createBot } from '../telegram/bot.js';

const make = (xsite = {}) => createService({ xsite, root: join(tmpdir(), 'sit-nothing-here'), patience: 50 });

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

test('a long sync answers "running" instead of holding the caller', async () => {
  let finish;
  const service = make({ sync: () => new Promise(resolve => { finish = resolve; }),
    check: async () => ({ state: 'active' }) });
  assert.deepEqual(await service.sync(), { state: 'running' });
  assert.equal((await service.status()).state, 'busy');
  finish({ modules: [{ name: 'Networks', added: 2, problems: ['forums'] }] });
  const done = await service.sync();
  assert.equal(done.state === 'running', false);
  assert.deepEqual((await service.status()).last.problems, ['Networks: forums']);
});

test('only the owner token can sign in, and there is nothing that writes to xSiTe', async t => {
  const server = createHttpServer({ service: make(), token: 't'.repeat(32), ownerToken: 'o'.repeat(32) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const model = createClient({ url, token: 't'.repeat(32) });
  await assert.rejects(model.search({ query: 'x1' }), { code: 'NO_SNAPSHOT' });
  for (const route of ['login', 'code']) await assert.rejects(model[route]({}), { code: 'OWNER_ONLY' });
  for (const route of ['post', 'draft']) await assert.rejects(model[route]({}), { code: 'NOT_FOUND' });
  await assert.rejects(createClient({ url, token: 'x'.repeat(32) }).list(), { code: 'UNAUTHORIZED' });
});

test('the bot answers only its owner, syncs and takes a code once', async () => {
  const sent = [];
  const calls = [];
  const xsite = { sync: async () => ({ state: 'done', modules: 2, newFiles: 3, problems: [] }),
    login: async () => ({ state: 'code_needed', message: 'Code?' }), code: async input => calls.push(input.code) };
  const bot = createBot({ telegram: async (method, body) => { sent.push([method, body]); }, xsite, userId: 1 });
  const chat = { id: 1, type: 'private' };
  const text = (value, from = 1) => bot.handle({ message: { text: value, chat, from: { id: from }, message_id: 2 } });
  await text('/sync', 2);
  assert.equal(sent.length, 0);
  await text('/sync');
  assert.match(sent.at(-1)[1].text, /2 module\(s\), 3 new/);
  await text('123456');
  assert.equal(calls.length, 0);
  await text('/signin');
  await text('123456');
  assert.deepEqual(calls, ['123456']);
  assert.ok(sent.some(([method]) => method === 'deleteMessage'));
});
