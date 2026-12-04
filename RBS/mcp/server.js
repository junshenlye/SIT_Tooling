#!/usr/bin/env node
// Agent interface: the same core as the CLI, exposed as MCP tools. Read-only against RBS.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import * as rbs from '../core/index.js';

const server = new McpServer({ name: 'sit-rbs', version: '0.1.0' });
const window = {
  date: z.string().describe('YYYY-MM-DD, Singapore'),
  from: z.string().describe('HH:MM, on the hour or half hour'),
  to: z.string().describe('HH:MM, on the hour or half hour'),
};
let queue = Promise.resolve(); // One browser profile, so one task at a time.

function tool(name, description, inputSchema, task) {
  server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint: true, openWorldHint: true } },
    (input, extra) => {
      const job = queue.then(async () => {
        try {
          const result = await task(input, { signal: extra.signal, log: message => console.error(message) });
          return { content: [{ type: 'text', text: JSON.stringify(result) }] };
        } catch (error) {
          const failure = error instanceof rbs.RbsError ? { status: error.code, message: error.message } :
            { status: 'FAILED', message: 'The RBS task failed.' };
          return { content: [{ type: 'text', text: JSON.stringify(failure) }], isError: true };
        }
      });
      queue = job.catch(() => {});
      return job;
    });
}

tool('rbs_status', 'Check whether RBS is signed in. Never opens a window.', {}, () => rbs.status());
tool('rbs_login', 'Sign in to RBS using the server configuration. Never ask for or handle the password. ' +
  'If it returns LOGIN_BLOCKED, stop and tell the user; do not retry.', {},
  (_input, options) => rbs.signIn(options));
tool('rbs_find_rooms', 'Find discussion rooms with verified free time. A status of "partial" or "unverified" means ' +
  'the answer is incomplete; say so. May open a sign-in window.',
  { ...window, duration: z.number().int().optional().describe('Minimum free minutes'),
    capacity: z.number().int().optional(), buildings: z.array(z.string()).max(32).optional() },
  (input, options) => rbs.find(input, options));
tool('rbs_room_schedule', 'Half-hour statuses for one exact room code.', { room: z.string(), ...window },
  (input, options) => rbs.schedule(input, options));
tool('rbs_list_bookings', "Read the signed-in user's bookings.",
  { filter: z.enum(['upcoming', 'pending', 'past']).optional() }, (input, options) => rbs.bookings(input, options));

await server.connect(new StdioServerTransport());
