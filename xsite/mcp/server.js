#!/usr/bin/env node
// For an agent app on the same computer: runs the service itself and talks over stdio.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { connect } from '../client/index.js';
import { createService } from '../server/service.js';
import { createMcpServer } from './tools.js';

// With XSITE_URL set it is a client of a running server instead.
const api = process.env.XSITE_URL ? await connect() : createService();
await createMcpServer(api).connect(new StdioServerTransport());
