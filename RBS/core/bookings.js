import { DASHBOARD_PATH, ORIGIN, RbsError } from './config.js';

const TABS = { upcoming: 1, pending: 2, past: 3 };

export function bookingStatus(status = 'upcoming') {
  if (!Object.hasOwn(TABS, status)) throw new RbsError('INVALID_STATUS', 'Choose upcoming, pending, or past.');
  return status;
}

const DATA_PATH = '/DHB001/GetDashBoardDataByStatus';

// The table is drawn empty first and filled by a second request, so that request is waited for and says
// how many rows to expect. Reading the table before then reported "no bookings" when there were some.
export async function listBookings(page, status) {
  const nextData = () => {
    const reply = page.waitForResponse(response => new URL(response.url()).pathname === DATA_PATH, { timeout: 20_000 });
    reply.catch(() => {}); // Awaited below; this stops a late failure being reported twice.
    return reply;
  };
  let reply = nextData();
  await page.goto(ORIGIN + DASHBOARD_PATH, { waitUntil: 'domcontentloaded' });
  if (new URL(page.url()).pathname !== DASHBOARD_PATH) {
    throw new RbsError('LOGIN_REQUIRED', 'The RBS session has expired.');
  }
  const rows = page.locator('#tblDashBoard.dataTable tbody tr');
  const drawn = filled => page.waitForFunction(expected => {
    const first = document.querySelector('#tblDashBoard.dataTable tbody tr');
    return Boolean(first) && (first.cells.length > 1) === expected;
  }, filled, { timeout: 12_000 });
  try {
    let { data } = await (await reply).json();
    if (status !== 'upcoming') {
      await drawn(data.length > 0);
      const before = await rows.first().elementHandle();
      reply = nextData();
      await page.locator(`#bookingStatusOption${TABS[status]}`).click();
      ({ data } = await (await reply).json());
      await before.waitForElementState('hidden', { timeout: 12_000 });
    }
    if (!Array.isArray(data)) throw new Error('unexpected reply');
    await drawn(data.length > 0);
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
