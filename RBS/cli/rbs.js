#!/usr/bin/env node
// Deterministic interface: fixed commands, no AI. Talks to the RBS server.
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { connect } from '../client/index.js';
import { RbsError } from '../shared/config.js';
import { unlock } from '../core/login.js';
import { format } from './format.js';

const USAGE = `Usage:
  rbs login | logout | status
  rbs find <date> <from> <to> [--duration MIN] [--capacity N] [--building E2,E6] [--kind badminton|pool]
  rbs room <code> <date> <from> <to> [--kind badminton|pool]
  rbs bookings [upcoming|pending|past]
  rbs plan <file.json>     up to 10 searches: {"items":[{"date","from","to",...}]}
  rbs unlock               run on the server machine, after fixing a blocked sign-in
Add --json for machine-readable output. Times are Singapore time.`;

try {
  const { values, positionals: [command, ...args] } = parseArgs({
    allowPositionals: true,
    options: {
      duration: { type: 'string' }, capacity: { type: 'string' }, building: { type: 'string' }, kind: { type: 'string' },
      json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const number = value => value === undefined ? undefined : Number(value);
  const send = async (route, body) => (await connect())(route, body);
  const commands = {
    login: [0, () => send('login')],
    logout: [0, () => send('logout')],
    status: [0, () => send('status')],
    unlock: [0, async () => {
      await unlock();
      return { status: 'unlocked', note: 'The next request may try your password again.' };
    }],
    find: [3, ([date, from, to]) => send('find', { date, from, to, duration: number(values.duration),
      capacity: number(values.capacity), buildings: values.building?.split(','), kind: values.kind })],
    room: [4, ([room, date, from, to]) => send('schedule', { room, date, from, to, kind: values.kind })],
    bookings: [0, ([filter]) => send('bookings', { filter })],
    plan: [1, async ([file]) => {
      let body;
      try {
        body = JSON.parse(await readFile(file, 'utf8'));
      } catch {
        throw new RbsError('INVALID_PLAN', 'The plan file must be readable JSON.');
      }
      return send('plan', body);
    }],
  };
  if (values.help || !command) console.log(USAGE);
  else if (!Object.hasOwn(commands, command) || args.length < commands[command][0]) {
    console.error(USAGE);
    process.exitCode = 2;
  } else {
    const result = await commands[command][1](args);
    console.log(values.json ? JSON.stringify(result, null, 2) : format(command, result));
  }
} catch (error) {
  const known = error instanceof RbsError || error.code?.startsWith('ERR_PARSE_ARGS');
  console.error(known ? `${error.code}: ${error.message}` : 'ERROR: The RBS command failed.');
  process.exitCode = 1;
}
