#!/usr/bin/env node
// Deterministic interface: fixed commands, no AI.
import { parseArgs } from 'node:util';
import * as rbs from '../core/index.js';
import { format } from './format.js';

const USAGE = `Usage:
  rbs login | logout | status | unlock
  rbs find <date> <from> <to> [--duration MIN] [--capacity N] [--building E2,E6]
  rbs room <code> <date> <from> <to>
  rbs bookings [upcoming|pending|past]
Add --json for machine-readable output. Times are Singapore time.`;

try {
  const { values, positionals: [command, ...args] } = parseArgs({
    allowPositionals: true,
    options: {
      duration: { type: 'string' }, capacity: { type: 'string' }, building: { type: 'string' },
      json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const options = { log: message => console.error(message) };
  const number = value => value === undefined ? undefined : Number(value);
  const commands = {
    login: [0, () => rbs.signIn(options)],
    logout: [0, () => rbs.signOut()],
    status: [0, () => rbs.status()],
    unlock: [0, () => rbs.unblock()],
    find: [3, ([date, from, to]) => rbs.find({ date, from, to, duration: number(values.duration),
      capacity: number(values.capacity), buildings: values.building?.split(',') }, options)],
    room: [4, ([room, date, from, to]) => rbs.schedule({ room, date, from, to }, options)],
    bookings: [0, ([filter]) => rbs.bookings({ filter }, options)],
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
  const known = error instanceof rbs.RbsError || error.code?.startsWith('ERR_PARSE_ARGS');
  console.error(known ? `${error.code}: ${error.message}` : 'ERROR: The RBS command failed.');
  process.exitCode = 1;
}
