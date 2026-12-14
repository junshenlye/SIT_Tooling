#!/usr/bin/env node
// Agent interface for a laptop. A thin client of the RBS server; it holds no SIT password.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer } from './tools.js';

await createMcpServer().connect(new StdioServerTransport());
