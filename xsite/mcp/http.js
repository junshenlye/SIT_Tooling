#!/usr/bin/env node
// For the hub on the private container network. It publishes no port and has no login of its own.
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { connect } from '../client/index.js';
import { createMcpServer } from './tools.js';

export function createMcpHttpServer(api) {
  return createServer(async (request, response) => {
    const reply = (status, text) => response.writeHead(status, { 'content-type': 'text/plain' }).end(text);
    try {
      if (request.url === '/health') return reply(200, 'ok');
      if (request.url !== '/mcp') return reply(404, 'Not found');
      if (request.method !== 'POST') return reply(405, 'Method not allowed');
      const server = createMcpServer(api);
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
  const port = Number(process.env.XSITE_MCP_PORT || 8080);
  createMcpHttpServer(await connect()).listen(port, process.env.XSITE_MCP_HOST || '0.0.0.0', () => console.error(`xSiTe MCP on ${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0));
}
