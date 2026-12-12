#!/usr/bin/env node
// Live check against real RBS, through your running server. Read-only. Run it yourself.
import { connect } from '../client/index.js';
import { today } from '../shared/time.js';

const date = today(new Date(Date.now() + 86_400_000));
let failed = false;

async function step(name, work) {
  const started = Date.now();
  try {
    const note = await work();
    console.log(`PASS  ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)  ${note}`);
    return true;
  } catch (error) {
    failed = true;
    console.log(`FAIL  ${name}  ${error.code ?? 'ERROR'}: ${error.message}`);
    return false;
  }
}

const call = await connect().catch(error => {
  console.log(`FAIL  server settings  ${error.code}: ${error.message}`);
  process.exit(1);
});

const signedIn = await step('sign in', async () => {
  const started = Date.now();
  const { signed_in_at: at } = await call('login');
  return Date.parse(at) < started ? 'saved cookies reused' : 'signed in with the password';
});

if (signedIn) {
  let first;
  await step('find rooms', async () => {
    const result = await call('find', { date, from: '14:00', to: '15:00' });
    if (result.status === 'unverified') throw Object.assign(new Error('Nothing could be checked.'), { code: 'UNVERIFIED' });
    first = result.rooms[0]?.room;
    return `${date} 14:00-15:00: ${result.status}, ${result.rooms.length} free of ${result.rooms_checked}` +
      `\n      compare on the website: ${result.rooms.slice(0, 3).map(room => room.room).join(', ') || 'none free'}`;
  });
  if (first) {
    await step('room schedule', async () => {
      const result = await call('schedule', { room: first, date, from: '08:00', to: '18:00' });
      return `${first}: ${result.slots.length} half hours read`;
    });
  }
  await step('my bookings', async () => {
    const result = await call('bookings', { filter: 'upcoming' });
    return `${result.bookings.length} upcoming (compare with your dashboard)`;
  });
}
console.log(failed ? '\nNot all checks passed.' :
  '\nAll checks passed. Restart the server and run again to confirm "saved cookies reused".');
process.exitCode = failed ? 1 : 0;
