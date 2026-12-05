// A stand-in for SIT sign-in and RBS. Every browser request is answered here; nothing leaves the machine.
import { LOGIN_HOST, ORIGIN } from '../../core/config.js';

export function fakeSit({ rooms = ['a', 'b'] } = {}) {
  const state = { passwords: 0, searches: 0, valid: new Set(), delay: 0, active: 0, overlap: 0,
    saves: [], bookings: [], saveResult: 'success', recordSave: true };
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
        return signedIn ? html('<input type="hidden" name="__RequestVerificationToken" value="x">') : go(login);
      }
      if (url.pathname === '/') return signedIn ? html('home') : go(login);
      if (!signedIn) return route.fulfill({ status: 401, body: '' });
      // Like the real dashboard: an empty table first, the bookings a moment later from a second request.
      if (url.pathname === '/DHB001/DHB001Page') {
        return html(`<table id="tblDashBoard" class="dataTable"><tbody><tr><td class="dt-empty">No data</td></tr></tbody></table>
          <script>fetch('/DHB001/GetDashBoardDataByStatus', { method: 'POST' }).then(r => r.json()).then(({ data }) => {
            if (data.length) setTimeout(() => { document.querySelector('tbody').innerHTML = data.map(row =>
              '<tr>' + row.map(cell => '<td>' + cell + '</td>').join('') + '</tr>').join(''); }, 100);
          });</script>`);
      }
      if (url.pathname === '/DHB001/GetDashBoardDataByStatus') {
        await new Promise(resolve => setTimeout(resolve, 600));
        return route.fulfill({ json: { data: state.bookings.map(b =>
          [b.room, b.date, b.time, 'N.A', 'study', 'Confirmed', 'BK1', '']) } });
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
        return route.fulfill({ json: ['1400', '1430'].map(time => ({ SLT_ID: `s${time}`, SLT_Time: time,
          SLT_STATUS: 1, Quota: 240, AllowMaxNumBooking: 5, IS_StudentLeader: false,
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
