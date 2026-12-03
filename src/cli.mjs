import { createInterface } from 'node:readline/promises';
import { portal, TaskError } from './config.mjs';
import { connect, saveSessionBundle, sessionRequest, sessionStatus } from './session.mjs';
import { findRooms, snapshotRooms } from './rbs.mjs';
import { fetchAvailability } from './availability.mjs';
import { createRoomWidget } from './room-widget.mjs';

async function inspect(context) {
  const input = createInterface({ input: process.stdin, output: process.stderr });
  try {
    while (await input.question('Open an authenticated RBS view. Press Enter to print its controls, or type q to quit: ') !== 'q') {
      const page = context.pages().filter(tab => new URL(tab.url()).origin === portal.origin).at(-1);
      if (!page || /^\/Account\//i.test(new URL(page.url()).pathname) ||
          await page.locator('input[type=password]').first().isVisible()) {
        process.stderr.write('Finish the SIT sign-in and open an RBS page first.\n');
        continue;
      }
      const controls = await page.locator('a[href], button, select, input:not([type=hidden]), table, [role=grid]').evaluateAll(nodes =>
        nodes.filter(node => node.getClientRects().length).slice(0, 150).map(node => {
          const target = node instanceof HTMLAnchorElement ? new URL(node.href) : null;
          return {
            tag: node.localName,
            id: node.id || undefined,
            name: node.getAttribute('name') || undefined,
            role: node.getAttribute('role') || undefined,
            type: node.getAttribute('type') || undefined,
            path: target?.origin === location.origin ? target.pathname : undefined,
          };
        }));
      process.stdout.write(`${JSON.stringify({ path: new URL(page.url()).pathname, controls }, null, 2)}\n`);
    }
  } finally {
    input.close();
  }
}

try {
  const [command, date, start_time, end_time, option, capacity] = process.argv.slice(2);
  sessionRequest.enterWith({ progress: message => process.stderr.write(`${message}\n`) });
  let result;
  if (command === 'connect') result = await connect();
  else if (command === 'save-session') result = await saveSessionBundle();
  else if (command === 'status') result = await sessionStatus();
  else if (command === 'inspect') await connect({ inspect });
  else if (['snapshot', 'find', 'room', 'widget'].includes(command)) {
    const params = { date, start_time, end_time };
    const task = command === 'snapshot' ? () => snapshotRooms(params) : command === 'room' ?
      () => fetchAvailability({ ...params, room: option ?? '' }, { includeSlots: true }) : command === 'widget' ?
      () => createRoomWidget({ ...params, min_capacity: option === undefined ? undefined : Number(option) }) :
      () => findRooms({ ...params, duration_minutes: option === undefined ? undefined : Number(option),
        min_capacity: capacity === undefined ? undefined : Number(capacity) });
    if (command === 'room' && !option) throw new TaskError('INVALID_SCOPE', 'Provide an exact room code.');
    result = await task();
  } else throw new TaskError('INVALID_COMMAND', 'Use status, connect, save-session, inspect, snapshot, find, room, or widget.');
  if (result) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error.code || 'ERROR'}: ${error instanceof TaskError ? error.message : 'The RBS command failed.'}\n`);
  process.exitCode = 1;
}
