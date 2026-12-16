import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listen } from '../telegram/listen.js';

test('only a caller with the router secret can hand the bot an update', async t => {
  const seen = [];
  const server = await listen(update => seen.push(update), { secret: 'right', port: 0 });
  t.after(() => server.close());
  const send = (headers, body = '{"update_id":1}', method = 'POST') =>
    fetch(`http://127.0.0.1:${server.address().port}/update`,
      { method, headers, ...(method === 'POST' && { body }) }).then(r => r.status);
  assert.equal(await send({}), 404);
  assert.equal(await send({ 'x-router-secret': 'wrong' }), 404);
  assert.equal(await send({ 'x-router-secret': 'right' }, undefined, 'GET'), 404);
  assert.equal(await send({ 'x-router-secret': 'right' }, 'not json'), 400);
  assert.deepEqual(seen, []);
  assert.equal(await send({ 'x-router-secret': 'right' }), 204);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, [{ update_id: 1 }]);
});
