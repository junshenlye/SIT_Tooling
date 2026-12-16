// The RBS tools. A remote caller gets only the ones that read: booking there happens in Telegram.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { connect } from '../client/index.js';
import { RbsError } from '../shared/config.js';
import { createPlanner, MAX_ITEMS } from './plan.js';
import { KINDS } from '../shared/kinds.js';

const REMOTE = new Set(['rbs_status', 'rbs_find_rooms', 'rbs_find_many', 'rbs_room_schedule', 'rbs_list_bookings']);

export function createMcpServer({ remote = false } = {}) {
  const server = new McpServer({ name: 'sit-rbs', version: '1.0.0' });
  const date = z.string().describe('YYYY-MM-DD, Singapore');
  const time = z.string().describe('HH:MM, on the hour or half hour');
  const kind = z.enum(Object.keys(KINDS)).optional()
    .describe('What to book. Leave out for discussion rooms. Sports, dance and labs need days of notice');
  const window = { date, from: time, to: time, kind };
  const search = { ...window, duration: z.number().int().optional().describe('Minimum free minutes'),
    capacity: z.number().int().optional(), buildings: z.array(z.string()).max(32).optional() };

  const rbs = async (route, input, options) => (await connect({ booking: !remote }))(route, input, options);
  const planner = createPlanner({ rbs });

  function register(name, description, inputSchema, annotations, run) {
    if (remote && !REMOTE.has(name)) return;
    server.registerTool(name, { description, inputSchema, annotations: { openWorldHint: true, ...annotations } },
      async (input, extra) => {
        try {
          return { content: [{ type: 'text', text: JSON.stringify(await run(input, extra)) }] };
        } catch (error) {
          const failure = error instanceof RbsError ? { status: error.code, message: error.message } :
            { status: 'FAILED', message: 'The RBS task failed.' };
          return { content: [{ type: 'text', text: JSON.stringify(failure) }], isError: true };
        }
      });
  }
  const read = (name, route, description, inputSchema) => register(name, description, inputSchema,
    { readOnlyHint: true }, (input, extra) => rbs(route, input, { signal: extra.signal }));

  // Long jobs report progress, so that the agent app does not give up on them.
  const long = extra => ({
    signal: extra.signal,
    progress: async (progress, total) => {
      const progressToken = extra._meta?.progressToken;
      if (progressToken === undefined) return;
      await extra.sendNotification({ method: 'notifications/progress', params: { progressToken, progress, total } });
    },
  });

  read('rbs_status', 'status', 'Check whether the server is signed in to RBS. Does not use the password.', {});
  read('rbs_login', 'login', 'Sign the server in to RBS. Never ask for or handle the password. ' +
    'If it returns LOGIN_BLOCKED, stop and tell the user; do not retry.', {});
  read('rbs_find_rooms', 'find', 'Find discussion rooms or other bookable facilities (see kind) with verified free time. A status of "partial" or ' +
    '"unverified" means the answer is incomplete; say so.', search);
  read('rbs_find_many', 'plan', 'Search several wanted times at once, to pick rooms before rbs_prepare_bookings. ' +
    'Name buildings to get every free room; without them rooms_left_out says how many are not shown.',
    { items: z.array(z.object(search)).min(1).max(10) });
  read('rbs_room_schedule', 'schedule', 'Half-hour statuses for one exact room code, or one court or table by the name a search returned.', { room: z.string(), ...window });
  read('rbs_list_bookings', 'bookings', "Read the signed-in user's bookings.",
    { filter: z.enum(['upcoming', 'pending', 'past']).optional() });

  register('rbs_prepare_bookings', 'Step 1 of booking, for one or many bookings such as a month of sessions. ' +
    'Asks RBS whether each is allowed and books NOTHING. Give each item room codes in order of preference. ' +
    'The user has a weekly allowance (about 240 minutes of discussion rooms): items over it are left out. ' +
    'Recreation facilities have their own rules, such as working days of notice (reason notice). ' +
    'For discussion rooms, a choice leaving a lone free half hour is refused (lone_gap). Ask for back-to-back time in one room as ' +
    'ONE item: split up, a piece may be refused as leaving a gap. Takes some seconds per room tried.',
    { items: z.array(z.object({ ...window, rooms: z.array(z.string()).min(1).max(5),
      attendees: z.number().int().min(1).max(100), purpose: z.string().min(3).max(200) })).min(1).max(MAX_ITEMS) },
    { readOnlyHint: true }, (input, extra) => planner.prepare(input, long(extra)));

  register('rbs_book_plan', 'Step 2: makes REAL bookings from a prepared plan. First show the user every ' +
    'will_book line and anything left out, and call this only after they say yes to that list. ' +
    'Never call it again for an "unconfirmed" result; have the user check RBS.',
    { plan_id: z.string(), bookings: z.array(z.string()).min(1).max(MAX_ITEMS).describe('The will_book lines, unchanged') },
    { destructiveHint: true }, (input, extra) => planner.book(input, long(extra)));

  register('rbs_cancel_bookings', 'REALLY cancels bookings; it cannot be undone, and a late one can carry a ' +
    'penalty (state "Cancelled With Penalty": tell the user). Take the details from ' +
    'rbs_list_bookings, show the user which ones, and call this only after they say yes to that list.',
    { bookings: z.array(z.object({ booking_id: z.string(), room: z.string(), date: z.string(), time: z.string() }))
      .min(1).max(MAX_ITEMS).describe('Copied from rbs_list_bookings: bookingId, room, date, time'),
    reason: z.string().min(3).max(100).describe('Shown to RBS') },
    { destructiveHint: true }, (input, extra) => planner.cancel(input, long(extra)));
  return server;
}
