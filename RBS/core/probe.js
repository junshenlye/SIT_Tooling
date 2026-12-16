#!/usr/bin/env node
// Shows what real RBS calls its recreation facilities, so shared/kinds.js can be set correctly.
// Read-only: it searches, and the browser is blocked from saving anything. Run it yourself, once
// RBS sign-in works. It prints facility names and page options, nothing about you or your bookings.
import { searchRooms } from './portal.js';
import { createSession, launchContext } from './session.js';
import { KINDS } from '../shared/kinds.js';
import { today } from '../shared/time.js';

const date = today(new Date(Date.now() + 7 * 86_400_000));
const session = createSession({ launch: async () => {
  const context = await launchContext();
  await context.route(/BookingSaving|SaveToCancel/i, route => route.abort());
  return context;
} });
try {
  await session.run(async page => {
    const selects = await page.evaluate(() => [...document.querySelectorAll('select')].map(select =>
      `${select.id || select.name}: ${[...select.options].slice(0, 40).map(option => option.text.trim()).join(' | ')}`));
    console.log('Choices on the booking page:');
    for (const line of selects) console.log(`  ${line}`);
    for (const [kind, { label, resourceType, search }] of Object.entries(KINDS)) {
      if (kind === 'room') continue;
      const { rooms } = await searchRooms(page, { kind, date, from: '18:00', to: '19:00' });
      console.log(`\n${label} (type "${resourceType}", search "${search}"): ${rooms.length} found on ${date}`);
      for (const row of rooms.slice(0, 20)) {
        console.log(`  ${String(row.RSRC_NAME).trim()}  capacity ${row.CAPACITY ?? '?'}  ` +
          `${row.IS_BOOKABLE ? 'bookable' : 'not bookable'}${row.IS_SUPT ? ', needs a supporter' : ''}${row.IS_APPRVL ? ', needs approval' : ''}`);
      }
    }
  });
} catch (error) {
  console.log(`${error.code ?? error.name}: ${error.code ? error.message : 'The probe failed.'}`);
  process.exitCode = 1;
} finally {
  await session.close();
}
