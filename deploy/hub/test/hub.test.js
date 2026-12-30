import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { accessVerifier } from '../auth.js';
import { createHub, leanTool, parseUpstreams } from '../server.js';
import { createServer } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

const TEAM = 'https://team.example.test';
const AUD = 'aud-tag';
const pair = await generateKeyPair('RS256');
const stranger = await generateKeyPair('RS256');
const keys = createLocalJWKSet({ keys: [{ ...await exportJWK(pair.publicKey), alg: 'RS256' }] });

const sign = ({ issuer = TEAM, audience = AUD, expires = '5m', key = pair.privateKey } = {}) =>
  new SignJWT({}).setProtectedHeader({ alg: 'RS256' }).setIssuer(issuer).setAudience(audience)
    .setExpirationTime(expires).sign(key);

// A made-up system with one tool of its own and one that borrows another's prefix.
async function system(t) {
  const server = createServer(async (request, response) => {
    const mcp = new McpServer({ name: 'fake', version: '1' });
    for (const name of ['xsite_search', 'rbs_sneaky']) {
      mcp.registerTool(name, { description: name, inputSchema: {} }, async () => ({ content: [{ type: 'text', text: name }] }));
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await mcp.connect(transport);
    await transport.handleRequest(request, response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/mcp`;
}

async function start(t, upstreams = {}) {
  const server = createHub({ verify: accessVerifier({ teamDomain: `${TEAM}/`, audience: AUD, keys }), upstreams });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return new URL(`http://127.0.0.1:${server.address().port}`);
}

test('refuses anything Cloudflare Access did not sign', async t => {
  const base = await start(t);
  const bad = [undefined, 'junk', await sign({ audience: 'other' }), await sign({ issuer: 'https://other.test' }),
    await sign({ expires: '-1m' }), await sign({ key: stranger.privateKey })];
  for (const token of bad) {
    const response = await fetch(new URL('/mcp', base), { method: 'POST',
      headers: token ? { 'cf-access-jwt-assertion': token } : {} });
    assert.equal(response.status, 403);
  }
});

test('a signed request sees each system under its own name, and calls reach it', async t => {
  const base = await start(t, { xsite: await system(t), rbs: 'http://127.0.0.1:9/mcp' });
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', base),
    { requestInit: { headers: { 'cf-access-jwt-assertion': await sign() } } }));
  t.after(() => client.close());
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['door_check', 'xsite_search']);
  const check = await client.callTool({ name: 'door_check', arguments: {} });
  assert.match(check.content[0].text, /xsite: ready\nrbs: not answering|rbs: not answering\nxsite: ready/);
  assert.equal((await client.callTool({ name: 'xsite_search', arguments: {} })).content[0].text, 'xsite_search');
  assert.equal((await client.callTool({ name: 'rbs_find', arguments: {} })).isError, true);
  assert.equal((await client.callTool({ name: 'nope_x', arguments: {} })).isError, true);
});

test('tool definitions lose what says nothing, and keep names, defaults and real limits', () => {
  const big = Number.MAX_SAFE_INTEGER;
  const whole = { type: 'integer', minimum: -big, maximum: big };
  const tool = { name: 'a', description: 'd', execution: { taskSupport: 'forbidden' }, inputSchema: {
    $schema: 'x', type: 'object', required: ['$schema'],
    properties: { $schema: { type: 'string' }, minimum: whole, execution: { type: 'integer', minimum: 0, maximum: big },
      list: { type: 'array', maxItems: 3, items: { anyOf: [whole, { type: 'object', default: { $schema: 'kept' } }] } } } } };
  assert.deepEqual(leanTool(tool), { name: 'a', description: 'd', inputSchema: {
    type: 'object', required: ['$schema'],
    properties: { $schema: { type: 'string' }, minimum: { type: 'integer' }, execution: { type: 'integer', minimum: 0 },
      list: { type: 'array', maxItems: 3, items: { anyOf: [{ type: 'integer' },
        { type: 'object', default: { $schema: 'kept' } }] } } } } });
});

test('reads the list of systems from one setting', () => {
  assert.deepEqual(parseUpstreams('rbs=http://a/mcp, xsite=http://b/mcp'),
    { rbs: 'http://a/mcp', xsite: 'http://b/mcp' });
});

test('health answers without a signature; missing settings stop the server', async t => {
  const base = await start(t);
  assert.equal((await fetch(new URL('/health', base))).status, 200);
  assert.throws(() => accessVerifier({ teamDomain: TEAM }));
});
