import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { TaskError } from './config.mjs';
import { closeWarmBrowser, connect, keepBrowserWarm, saveSessionBundle, sessionRequest, sessionStatus } from './session.mjs';
import { bookingPortal, findRooms, myBookings, rbsCatalog, searchRooms, snapshotRooms } from './rbs.mjs';
import { availabilityQuery, fetchAvailability } from './availability.mjs';
import { createRoomWidget, pickerMime, pickerUri, widgetTemplate } from './room-widget.mjs';
import { visualizeRooms } from './visualization.mjs';

const server = new McpServer({ name: 'sit-tooling', version: '0.1.0' });
keepBrowserWarm();
server.server.onclose = () => { void closeWarmBrowser().catch(() => {}); };
const readOnly = { readOnlyHint: true, openWorldHint: true };
const windowSchema = {
  date: z.string().describe('YYYY-MM-DD in Singapore'),
  start_time: z.string().describe('HH:MM in 24-hour Singapore time'),
  end_time: z.string().describe('HH:MM in 24-hour Singapore time'),
};
const visualizationResult = z.discriminatedUnion('status', [
  z.object({ status: z.literal('candidates_only'), date: z.iso.date(), from: z.iso.time(), to: z.iso.time(),
    checked_at: z.iso.datetime({ offset: true }), result_cap_reached: z.boolean(),
    candidates: z.array(z.object({ room: z.string(), building: z.string(), capacity: z.number().int().nonnegative().nullable() })) }),
  z.object({ status: z.enum(['complete', 'partial', 'unverified']), date: z.iso.date(),
    start_time: z.iso.time(), end_time: z.iso.time(), checked_at: z.iso.datetime({ offset: true }),
    total_matches: z.number().int().nonnegative().optional(), truncated_partitions: z.number().int().nonnegative().optional(),
    checked_locations: z.array(z.string()), missing_locations: z.array(z.object({ location: z.string() })),
    rooms: z.array(z.object({ room: z.string(), location: z.string() })) }),
]);
let lastTask = Promise.resolve();

function run(task, params, extra, format = result => ({
  content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result,
})) {
  let step = 0;
  const progressToken = extra?._meta?.progressToken;
  const progress = async message => {
    if (progressToken === undefined) return;
    await extra.sendNotification({ method: 'notifications/progress',
      params: { progressToken, progress: ++step, message } });
  };
  const job = lastTask.then(async () => {
    try {
      const result = await sessionRequest.run({ signal: extra?.signal, progress }, () => task(params));
      return format(result);
    } catch (error) {
      const result = error instanceof TaskError ? { status: error.code, message: error.message } :
        { status: 'RBS_TASK_FAILED', message: 'The portal task could not complete. Inspect the authenticated view locally.' };
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result, isError: true };
    }
  });
  lastTask = job.then(() => {});
  return job;
}

server.registerTool('connect_sit', {
  description: 'Use for a standalone SIT connection request. Checks the current session, tries the saved bundle, opens sign-in only if required, and saves the verified session in this call. For a room request call the room tool directly.',
  inputSchema: {}, annotations: { destructiveHint: false, openWorldHint: true },
}, (params, extra) => run(() => connect(), params, extra));

server.registerTool('rbs_save_session', {
  description: 'Use only for an explicit request to save the SIT session. Connection and room tools already save it automatically.',
  inputSchema: {}, annotations: { destructiveHint: false, openWorldHint: true },
}, (params, extra) => run(saveSessionBundle, params, extra));

server.registerTool('rbs_session_status', {
  description: 'Report connection state on request. Room tools check the session themselves.',
  inputSchema: {}, annotations: readOnly,
}, (params, extra) => run(sessionStatus, params, extra));

server.registerTool('rbs_catalog', {
  description: 'Read the resource types and time choices shown on the authenticated RBS search form.',
  inputSchema: {}, annotations: readOnly,
}, (params, extra) => run(rbsCatalog, params, extra));

server.registerTool('rbs_search_rooms', {
  description: 'Read discussion-room candidates from the RBS search form. Results do not verify contiguous half-hour slots. Inspect status and result_cap_reached before presenting them.',
  inputSchema: { ...windowSchema, room: z.string().optional(), buildings: z.array(z.string()).optional() },
  annotations: readOnly,
}, (params, extra) => run(searchRooms, params, extra));

server.registerTool('rbs_find_rooms', {
  description: 'Find verified continuous discussion-room windows. Returns up to ten matches and coverage. Use this for normal room requests.',
  inputSchema: { ...windowSchema, duration_minutes: z.number().int().positive().multipleOf(30).optional(),
    min_capacity: z.number().int().nonnegative().optional(), buildings: z.array(z.string().min(1)).min(1).max(32).optional() },
  annotations: readOnly,
}, (params, extra) => run(findRooms, params, extra));

server.registerTool('rbs_room_schedule', {
  description: 'Read verified half-hour slot statuses for one exact discussion-room code.',
  inputSchema: { ...windowSchema, room: z.string().trim().min(1).max(100) }, annotations: readOnly,
}, (params, extra) => run(input => fetchAvailability(input, { includeSlots: true }), params, extra));

server.registerTool('snapshot_rooms', {
  description: 'Find SIT discussion rooms free for the entire requested window. All inputs use Singapore time. A partial or unverified response means some or all locations could not be checked.',
  inputSchema: windowSchema, annotations: readOnly,
}, (params, extra) => run(snapshotRooms, params, extra));

server.registerTool('rbs_list_bookings', {
  description: 'Read the signed-in user’s upcoming, pending, or past bookings from the RBS dashboard. Inspect more_pages for truncated results.',
  inputSchema: { status: z.enum(['upcoming', 'pending', 'past']).optional() }, annotations: readOnly,
}, (params, extra) => run(myBookings, params, extra));

server.registerTool('rbs_visualize_rooms', {
  description: 'Chart an existing room result without querying RBS again. Prefer a full snapshot for counts across all matches.',
  inputSchema: { result: visualizationResult },
  annotations: { readOnlyHint: true, openWorldHint: false },
}, params => {
  const result = visualizeRooms(params);
  return { content: [{ type: 'text', text: result.markdown }], structuredContent: result };
});

server.registerResource('room-picker', pickerUri, { mimeType: pickerMime }, async () => ({
  contents: [{ uri: pickerUri, mimeType: pickerMime, text: await widgetTemplate() }],
}));

server.registerTool('rbs_room_widget', {
  _meta: { ui: { resourceUri: pickerUri }, 'openai/outputTemplate': pickerUri },
  description: 'Call once for a room picker. This call checks the session, restores it or waits for SIT sign-in when needed, saves it and runs the requested search. Users can change start time, duration, and building within the fetched window.',
  inputSchema: { ...windowSchema, min_capacity: z.number().int().nonnegative().optional() },
  annotations: { destructiveHint: false, openWorldHint: true },
}, async (params, extra) => {
  const response = await run(input => createRoomWidget(input, { mcp: true }), params, extra, result => result);
  if (response.isError) {
    const failure = response.structuredContent;
    if (failure.status !== 'BROWSER_START_FAILED') return response;
    const query = availabilityQuery({ ...params, duration_minutes: 30 });
    const command = `node src/cli.mjs widget ${query.date} ${query.from} ${query.to} ${query.minCapacity}`;
    return { ...response, structuredContent: { ...failure, local_command: command },
      content: [{ type: 'text', text: `${failure.message} To run this exact room search, open Terminal in SIT_Tooling and run ${command}` }] };
  }
  return response;
});

server.registerTool('rbs_booking_portal', {
  description: 'Return the official SIT Resource Booking System URL for reviewing, making, or cancelling a booking in RBS.',
  inputSchema: {}, annotations: readOnly,
}, () => run(bookingPortal));

await server.connect(new StdioServerTransport());
