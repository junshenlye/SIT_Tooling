#!/usr/bin/env node
// For the hub on the private container network. No port published, no login of its own.
// It only reads unless RBS_MCP_BOOKING=1, which adds booking and cancelling.
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMcpServer, createState } from './tools.js';

export function createMcpHttpServer({ booking = process.env.RBS_MCP_BOOKING === '1', ...options } = {}) {
  // Plans and jobs live here, not in the per-request server, so that a later call finds them.
  const state = createState({ ...options, remote: true, booking });
  return createServer(async (request, response) => {
    const reply = (status, text) => response.writeHead(status, { 'content-type': 'text/plain' }).end(text);
    try {
      if (request.url === '/health') return reply(200, 'ok');
      if (request.url !== '/mcp') return reply(404, 'Not found');
      if (request.method !== 'POST') return reply(405, 'Method not allowed');
      const server = createMcpServer({ remote: true, booking, state });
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
  const port = Number(process.env.RBS_MCP_PORT || 8080);
  createMcpHttpServer().listen(port, process.env.RBS_MCP_HOST || '0.0.0.0', () => console.error(`RBS MCP on ${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0));
}
