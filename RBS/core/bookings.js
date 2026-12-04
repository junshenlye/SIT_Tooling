import { DASHBOARD_PATH, ORIGIN, RbsError } from './config.js';

const TABS = { upcoming: 1, pending: 2, past: 3 };

export function bookingStatus(status = 'upcoming') {
  if (!Object.hasOwn(TABS, status)) throw new RbsError('INVALID_STATUS', 'Choose upcoming, pending, or past.');
  return status;
}

export async function listBookings(page, status) {
  await page.goto(ORIGIN + DASHBOARD_PATH, { waitUntil: 'domcontentloaded' });
  if (new URL(page.url()).pathname !== DASHBOARD_PATH) {
    throw new RbsError('LOGIN_REQUIRED', 'The RBS session has expired.');
  }
  const rows = page.locator('#tblDashBoard.dataTable tbody tr');
  try {
    await rows.first().waitFor({ state: 'attached', timeout: 12_000 });
    if (status !== 'upcoming') {
      const before = await rows.first().elementHandle();
      await page.locator(`#bookingStatusOption${TABS[status]}`).click();
      await before.waitForElementState('hidden', { timeout: 12_000 });
      await rows.first().waitFor({ state: 'attached', timeout: 12_000 });
    }
  } catch {
    throw new RbsError('UNVERIFIED', 'The booking list did not load as expected.');
  }
  const records = await rows.evaluateAll(items => items.map(row => {
    if (row.cells.length === 1 && row.cells[0].classList.contains('dt-empty')) return null;
    const [room, date, time, , purpose, state, bookingId] = [...row.cells].map(cell => cell.innerText.trim());
    return { room, date, time, purpose, status: state, bookingId };
  }));
  const bookings = records.filter(Boolean);
  if (bookings.some(booking => !booking.bookingId)) {
    throw new RbsError('UNVERIFIED', 'RBS changed the layout of the booking list.');
  }
  const more = await page.locator('#tblDashBoard_wrapper .dt-paging .next:not(.disabled)').count();
  return { filter: status, bookings, more_pages: Boolean(more), checked_at: new Date().toISOString() };
}
