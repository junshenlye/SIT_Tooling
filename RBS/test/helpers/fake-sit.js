// A stand-in for SIT sign-in and RBS. Every browser request is answered here; nothing leaves the machine.
import { LOGIN_HOST, ORIGIN } from '../../shared/config.js';

export function fakeSit({ rooms = ['a', 'b'] } = {}) {
  const state = { pages: 0, passwords: 0, searches: 0, valid: new Set(), delay: 0, active: 0, overlap: 0,
    saves: [], bookings: [], saveResult: 'success', recordSave: true, cancels: [], cancelResult: 'success' };
  // A booking's number, defaulting to its place in the list.
  const idOf = (booking, i) => booking.id ?? `BKG0000000${i + 1}`;
  const login = `https://${LOGIN_HOST}/adfs/ls/`;

  async function prepare(context) {
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const html = (body, headers) => route.fulfill({ contentType: 'text/html', body, headers });
      const go = target => html(`<script>location.replace('${target}')</script>`);
      if (url.hostname === LOGIN_HOST) {
        if (request.method() !== 'POST') {
          return html(`<form method="post" action="${login}"><input id="userNameInput" name="u">
            <input id="passwordInput" name="p" type="password"><button id="submitButton">Sign in</button></form>`);
        }
        state.passwords++;
        return go(`${ORIGIN}/signed-in?ticket=${state.passwords}`);
      }
      if (url.pathname === '/signed-in') {
        const ticket = `t${url.searchParams.get('ticket')}`;
        state.valid.add(ticket);
        await context.addCookies([{ name: '.AspNet.Cookies', value: ticket, url: ORIGIN }]);
        return html('home');
      }
      const cookie = (await context.cookies(ORIGIN)).find(item => item.name === '.AspNet.Cookies');
      const signedIn = state.valid.has(cookie?.value);
      if (url.pathname === '/SRB001/SRB001Page') {
        state.pages++;
        return signedIn ? html('<input type="hidden" name="__RequestVerificationToken" value="x">') : go(login);
      }
      if (url.pathname === '/') return signedIn ? html('home') : go(login);
      if (!signedIn) return route.fulfill({ status: 401, body: '' });
      if (url.pathname === '/DHB001/GetDashBoardDataByStatus') {
        const tab = new URLSearchParams(request.postData()).get('bookingStatus');
        const rows = state.bookings.map((b, i) => ({ ...b, id: idOf(b, i) })).filter(b => (b.tab ?? 'current') === tab);
        return route.fulfill({ json: { data: rows.map(b => [b.room, b.date, b.time, 'N.A', '<span>study</span>',
          `<label>${b.status ?? 'Confirmed'}</label>`, b.id, b.locked || b.status ? '' : b.id]) } });
      }
      if (url.pathname === '/common/EncryptDecryptFunc') {
        const id = new URLSearchParams(request.postData()).get('_encryptData');
        return route.fulfill({ contentType: 'text/plain', body: `enc+${Buffer.from(id).toString('base64')}` });
      }
      if (url.pathname === '/DHB001/BookingCancel') {
        const secret = url.search.match(/BKG_ID=([^&]+)/)[1];
        const id = Buffer.from(secret.slice(4), 'base64').toString();
        const booking = state.bookings.find((b, i) => idOf(b, i) === id);
        const shown = state.cancelPage ?? `${booking?.room} ${booking?.date}`;
        return html(`<input type="hidden" name="__RequestVerificationToken" value="x">
          <input type="hidden" id="bookingid" value="${secret}"><p>${shown}</p>`);
      }
      if (url.pathname === '/DHB001/SaveToCancel') {
        const form = new URLSearchParams(request.postData());
        state.cancels.push(form);
        const id = Buffer.from(form.get('bookID[]').slice(4), 'base64').toString();
        if (state.cancelResult !== 'fail' && !state.keepCancelled) {
          // Like the real one: the booking stays in the list, marked as cancelled.
          state.bookings = state.bookings.map((b, i) => ({ ...b, id: idOf(b, i) }))
            .map(b => b.id === id ? { ...b, status: 'Cancelled With Penalty' } : b);
        }
        if (state.cancelResult === 'drop') return route.abort();
        return route.fulfill({ contentType: 'text/plain', body: state.cancelResult });
      }
      if (url.pathname === '/SRB001/GetPermissionByIDs') {
        return route.fulfill({ json: { permission: [{ PRMSN: 1, APPRV_EXEMP: false, SUPPT_EXEMP: false }] } });
      }
      if (url.pathname === '/SRB001/NormalBookingConfirmation') {
        const form = new URLSearchParams(request.postData());
        state.confirming = form;
        return route.fulfill({ json: { bookingType: 'normalbooking', numSppt: 0, overwrite: false,
          ConflictSlotList: [], AvailableSlotList: [{ SlotDate: form.get('SearchDate') }],
          spptList: [{ EMAIL: 'someone@example.test' }], ...state.confirmation } });
      }
      if (url.pathname === '/SRB001/BookingSaving') {
        state.saves.push(new URLSearchParams(request.postData()));
        if (state.saveResult === 'success' && state.recordSave) {
          const slots = JSON.parse(state.confirming.get('SlotList'));
          state.bookings.push({ room: `E2-01-01-DR${state.confirming.get('RSRC_ID')}`,
            date: state.confirming.get('SearchDate'),
            time: `${slots[0].SLT_Time} - ${slots.at(-1).SLT_Desc.split('-')[1]}` });
        }
        if (state.saveResult === 'drop') return route.abort();
        return route.fulfill({ json: { result: state.saveResult, showdata: {} } });
      }
      if (url.pathname === '/SRB001/SearchSRB001List') {
        state.searches++;
        state.overlap = Math.max(state.overlap, ++state.active);
        await new Promise(resolve => setTimeout(resolve, state.delay));
        state.active--;
        return route.fulfill({ json: rooms.map(id => ({ RSRC_ID: id, RSRC_NAME: `E2-01-01-DR${id}`,
          CAPACITY: 6, IS_PERMITTED: true, IS_BOOKABLE: true })) });
      }
      if (url.pathname === '/MRB002/ResourceReload') {
        return html(rooms.flatMap(id => ['14:00', '14:30'].map(slot =>
          `<div data-rsrcid="${id}" data-slot="${slot}" data-slotstatus="1"></div>`)).join(''));
      }
      if (url.pathname === '/SRB001/GetTimeSlotListByresidNdatetime') {
        return route.fulfill({ json: (state.slots ?? [['1400', 1], ['1430', 1]]).map(([time, status]) => ({
          SLT_ID: `s${time}`, SLT_Time: time, SLT_STATUS: status, Quota: 240, AllowMaxNumBooking: 5, IS_StudentLeader: false,
          encryptedSlotStatus: 'e', encryptedSLT_Time: `e${time}` })) });
      }
      if (url.pathname === '/SRB001/CheckSingleBookingRule') {
        state.checked = new URLSearchParams(request.postData());
        return route.fulfill({ json: { _ret: state.rule ?? 'true', isbkg_rule: true } });
      }
      return route.fulfill({ json: [] });
    });
  }
  return { state, prepare, expireAll: () => state.valid.clear() };
}
