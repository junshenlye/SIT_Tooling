import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bookingPath, portal, portalUrl } from '../src/config.mjs';
import { authState } from '../src/session.mjs';
import { bookingPortal, coversWindow, normalizeRoomCard, validateWindow } from '../src/rbs.mjs';

test('accepts Singapore date windows and rejects impossible or inverted windows', () => {
  const window = { date: '2028-02-29', start_time: '09:00', end_time: '10:00' };
  assert.doesNotThrow(() => validateWindow(window));
  assert.throws(() => validateWindow({ ...window, date: '2026-02-29' }), { code: 'INVALID_WINDOW' });
  assert.throws(() => validateWindow({ ...window, end_time: '09:00' }), { code: 'INVALID_WINDOW' });
  assert.throws(() => validateWindow({ ...window, end_time: '24:00' }), { code: 'INVALID_WINDOW' });
});

test('requires uninterrupted coverage across adjacent slots', () => {
  const slots = [{ start: '10:30', end: '11:00' }, { start: '10:00', end: '10:30' }];
  assert.equal(coversWindow(slots, '10:00', '11:00'), true);
  assert.equal(coversWindow(slots, '10:00', '11:01'), false);
  assert.equal(coversWindow([slots[0]], '10:00', '11:00'), false);
});

test('accepts only URLs on the official RBS origin', () => {
  assert.equal(portalUrl('/Home/FAQPage'), `${portal.href}Home/FAQPage`);
  assert.equal(bookingPortal().url, portalUrl(bookingPath));
  assert.throws(() => portalUrl('//example.com'), { code: 'INVALID_CONFIGURATION' });
});

test('distinguishes a sign-in redirect, unrelated page, and verified sign-in', async () => {
  const page = (url, visible = '') => ({
    url: () => url,
    locator: selector => ({
      first: () => ({ isVisible: async () => selector === visible }),
      count: async () => Number(selector === visible),
      isVisible: async () => selector === visible,
    }),
  });
  assert.equal(await authState(page('https://fs.singaporetech.edu.sg/adfs/ls/')), 'login_required');
  assert.equal(await authState(page('https://example.com', '#signed-in'), '#signed-in'), 'unknown');
  assert.equal(await authState(page(bookingPortal().url, '#signed-in'), '#signed-in'), 'connected');
  assert.equal(await authState(page(bookingPortal().url)), 'unknown');
  assert.equal(await authState(page(portalUrl('/Home/ErrorPage?code=1001'))), 'login_required');
  assert.equal(await authState(page(bookingPortal().url, 'input[name="__RequestVerificationToken"]')), 'connected');
});

test('extracts a discussion room, building, and capacity from an RBS card', () => {
  assert.deepEqual(normalizeRoomCard('W3-06-07-DR09/Discussion Room\nCapacity: 8'),
    { room: 'W3-06-07-DR09', building: 'W3', capacity: 8 });
  assert.equal(normalizeRoomCard('No resources found'), null);
});
