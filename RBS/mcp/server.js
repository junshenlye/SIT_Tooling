#!/usr/bin/env node
// Agent interface for a laptop. A thin client of the RBS server; it holds no SIT password.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { connect } from '../client/index.js';
import { RbsError } from '../core/config.js';

const server = new McpServer({ name: 'sit-rbs', version: '0.3.0' });
const window = {
  date: z.string().describe('YYYY-MM-DD, Singapore'),
  from: z.string().describe('HH:MM, on the hour or half hour'),
  to: z.string().describe('HH:MM, on the hour or half hour'),
};
const search = { ...window, duration: z.number().int().optional().describe('Minimum free minutes'),
  capacity: z.number().int().optional(), buildings: z.array(z.string()).max(32).optional() };

function tool(name, route, description, inputSchema) {
  server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint: true, openWorldHint: true } },
    async (input, extra) => {
      try {
        const result = await (await connect())(route, input, { signal: extra.signal });
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      } catch (error) {
        const failure = error instanceof RbsError ? { status: error.code, message: error.message } :
          { status: 'FAILED', message: 'The RBS task failed.' };
        return { content: [{ type: 'text', text: JSON.stringify(failure) }], isError: true };
      }
    });
}

tool('rbs_status', 'status', 'Check whether the server is signed in to RBS. Does not use the password.', {});
tool('rbs_login', 'login', 'Sign the server in to RBS. Never ask for or handle the password. ' +
  'If it returns LOGIN_BLOCKED, stop and tell the user; do not retry.', {});
tool('rbs_find_rooms', 'find', 'Find discussion rooms with verified free time. A status of "partial" or ' +
  '"unverified" means the answer is incomplete; say so.', search);
tool('rbs_plan_bookings', 'plan', 'Check several wanted slots at once (for example a week of study sessions). ' +
  'Searches only; nothing is booked. Tell the user to book in RBS.',
  { items: z.array(z.object(search)).min(1).max(10) });
tool('rbs_room_schedule', 'schedule', 'Half-hour statuses for one exact room code.', { room: z.string(), ...window });
tool('rbs_list_bookings', 'bookings', "Read the signed-in user's bookings.",
  { filter: z.enum(['upcoming', 'pending', 'past']).optional() });

await server.connect(new StdioServerTransport());
