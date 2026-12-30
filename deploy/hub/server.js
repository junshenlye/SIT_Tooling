#!/usr/bin/env node
// The one address Claude connects to. It checks Cloudflare's signature, then passes each tool call to the
// system that owns the tool. It holds no SIT password, no session and no system code.
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { accessVerifier } from './auth.js';
import { createMetrics } from './metrics.js';

const metrics = createMetrics();

const CHECK = { name: 'door_check', description: 'Confirms Claude can reach the home server, and says which ' +
  'systems are answering.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } };
const text = value => ({ content: [{ type: 'text', text: value }] });

// "rbs=http://rbs-mcp:8080/mcp,xsite=http://xsite-mcp:8080/mcp". A tool's name starts with its system's.
export const parseUpstreams = value => Object.fromEntries(String(value ?? '').split(',').filter(Boolean)
  .map(entry => [entry.slice(0, entry.indexOf('=')).trim(), entry.slice(entry.indexOf('=') + 1).trim()]));

// What the MCP library adds to every definition and tells a model nothing, while every token of it is read on
// each conversation. Names of properties, and values such as defaults, are left as they are.
const SCHEMA_MAPS = new Set(['properties', 'patternProperties', '$defs', 'definitions']);
const SCHEMA_VALUES = new Set(['default', 'const', 'enum', 'examples', 'required']);
const noise = (key, value) => key === '$schema' ||
  (key === 'minimum' && value === Number.MIN_SAFE_INTEGER) || (key === 'maximum' && value === Number.MAX_SAFE_INTEGER);

function lean(schema) {
  if (Array.isArray(schema)) return schema.map(lean);
  if (!schema || typeof schema !== 'object') return schema;
  return Object.fromEntries(Object.entries(schema).filter(([key, value]) => !noise(key, value)).map(([key, value]) =>
    [key, SCHEMA_VALUES.has(key) ? value : SCHEMA_MAPS.has(key) ?
      Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, lean(inner)])) : lean(value)]));
}

export const leanTool = ({ execution, inputSchema, ...tool }) => ({ ...tool, inputSchema: lean(inputSchema) });

async function withUpstream(url, task) {
  const client = new Client({ name: 'sit-hub', version: '0.1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)), { timeout: 5_000 });
  try {
    return await task(client);
  } finally {
    await client.close().catch(() => {});
  }
}

function mcpServer(upstreams) {
  const server = new Server({ name: 'sit', version: '0.1.0' }, { capabilities: { tools: {} } });
  const listAll = () => Promise.all(Object.entries(upstreams).map(async ([name, url]) => {
    try {
      const { tools } = await withUpstream(url, client => client.listTools());
      return { name, tools: tools.filter(tool => tool.name.startsWith(`${name}_`)) };
    } catch {
      return { name, down: true, tools: [] };
    }
  }));
  server.setRequestHandler(ListToolsRequestSchema, async () =>
    ({ tools: [CHECK, ...(await listAll()).flatMap(system => system.tools.map(leanTool))] }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    if (params.name === 'door_check') {
      const systems = (await listAll()).map(system => `${system.name}: ${system.down ? 'not answering' : 'ready'}`);
      return text([`The door works. Server time: ${new Date().toISOString()}`, ...systems].join('\n'));
    }
    const owner = params.name.split('_')[0];
    if (!Object.hasOwn(upstreams, owner)) return { ...text(`No such tool: ${params.name}`), isError: true };
    try {
      return await metrics.timed('sit_tool', { system: owner, tool: params.name },
        () => withUpstream(upstreams[owner], client => client.callTool(
          { name: params.name, arguments: params.arguments }, undefined, { timeout: 90_000 })),
        result => !result.isError);
    } catch {
      return { ...text(`The ${owner} system did not answer. Do not repeat an action without checking first.`),
        isError: true };
    }
  });
  return server;
}

// Asks each MCP server for its tools, so there is a response time and an uptime even when nobody is using them.
function startProbes(upstreams, everyMs = 30_000) {
  const probe = () => {
    for (const [system, url] of Object.entries(upstreams)) {
      metrics.timed('sit_probe', { system }, () => withUpstream(url, client => client.listTools())).catch(() => {});
    }
  };
  setTimeout(probe, 5_000).unref();
  setInterval(probe, everyMs).unref();
}

export function createHub({ verify, upstreams }) {
  return createServer(async (request, response) => {
    const reply = (status, body) => response.writeHead(status, { 'content-type': 'text/plain' }).end(body);
    try {
      const path = new URL(request.url, 'http://local').pathname;
      if (path === '/health') return reply(200, 'ok');
      if (!await verify(request)) return reply(403, 'Forbidden');
      if (path !== '/mcp') return reply(404, 'Not found');
      // Stateless: each request gets its own server, so a restart never strands a client.
      if (request.method !== 'POST') return reply(405, 'Method not allowed');
      const server = mcpServer(upstreams);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      response.on('close', () => { transport.close(); server.close(); });
      await server.connect(transport);
      await transport.handleRequest(request, response);
    } catch (error) {
      console.error(error.message);
      if (!response.headersSent) reply(500, 'Server error');
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!process.env.OWNER_EMAIL?.trim()) throw new Error('OWNER_EMAIL must be set: the hub serves one person.');
    const verify = accessVerifier({ teamDomain: process.env.TEAM_DOMAIN, audience: process.env.ACCESS_AUD,
      ownerEmail: process.env.OWNER_EMAIL });
    const upstreams = parseUpstreams(process.env.UPSTREAMS);
    if (process.env.METRICS_PORT) {
      metrics.serve(Number(process.env.METRICS_PORT));
      startProbes(upstreams);
    }
    createHub({ verify, upstreams })
      .listen(8080, '0.0.0.0', () => console.error('Hub listening on 8080'));
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
