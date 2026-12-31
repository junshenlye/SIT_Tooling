import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createHub } from '../server.js';

const TOKEN = 't'.repeat(64);

// A made-up deployer that records what the hub sent it.
async function deployer(t, seen) {
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    seen.push({ path: request.url, auth: request.headers.authorization, body: JSON.parse(body || '{}') });
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ path: request.url }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

async function connect(t, options) {
  const hub = createHub({ verify: async () => true, upstreams: {}, ...options });
  hub.listen(0, '127.0.0.1');
  await once(hub, 'listening');
  t.after(() => hub.close());
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${hub.address().port}/mcp`)));
  t.after(() => client.close());
  return client;
}

test('without a deployer there are no deploy tools', async t => {
  const client = await connect(t, {});
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['door_check']);
  assert.equal((await client.callTool({ name: 'deploy_run', arguments: {} })).isError, true);
});

test('deploy tools pass only dry_run, with the token, and nothing else from the call', async t => {
  const seen = [];
  const client = await connect(t, { deployer: { url: await deployer(t, seen), token: TOKEN, label: 'the demo app' } });
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.map(tool => tool.name), ['door_check', 'deploy_run', 'deploy_status']);
  assert.match(tools[1].description, /the demo app/);
  await client.callTool({ name: 'deploy_run', arguments: { dry_run: true, dir: '/etc', command: 'x' } });
  await client.callTool({ name: 'deploy_run', arguments: { dry_run: 'yes' } });
  await client.callTool({ name: 'deploy_status', arguments: { dir: '/etc' } });
  assert.deepEqual(seen, [
    { path: '/deploy', auth: `Bearer ${TOKEN}`, body: { dry_run: true } },
    { path: '/deploy', auth: `Bearer ${TOKEN}`, body: { dry_run: false } },
    { path: '/status', auth: `Bearer ${TOKEN}`, body: {} },
  ]);
});

test('a deployer that does not answer is an error, not a success', async t => {
  const client = await connect(t, { deployer: { url: 'http://127.0.0.1:9', token: TOKEN, label: 'x' } });
  const result = await client.callTool({ name: 'deploy_status', arguments: {} });
  assert.equal(result.isError, true);
});
