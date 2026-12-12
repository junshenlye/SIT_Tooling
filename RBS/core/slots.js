import { clock, minutes } from '../shared/time.js';

const STATUS = {
  1: 'available', 2: 'pending_approval', 3: 'confirmed', 5: 'pending_supporter',
  6: 'reserved', 7: 'closed', 8: 'unavailable',
};

// One entry per half hour inside the window. Anything contradictory is "unknown", never free.
export function toSlots(rows, from, to) {
  const byStart = new Map();
  for (const row of rows) {
    if (!/^\d{1,2}:\d{2}/.test(row.start ?? '')) continue;
    const start = minutes(row.start);
    if (start < minutes(from) || start + 30 > minutes(to)) continue;
    const status = STATUS[Number(row.status)] ?? 'unknown';
    const previous = byStart.get(start);
    byStart.set(start, previous && previous !== status ? 'unknown' : status);
  }
  return [...byStart].sort(([a], [b]) => a - b)
    .map(([start, status]) => ({ from: clock(start), to: clock(start + 30), status }));
}

// Joins back-to-back available slots. A missing slot breaks the window.
export function freeWindows(slots, duration = 30) {
  const windows = [];
  for (const slot of slots) {
    if (slot.status !== 'available') continue;
    const last = windows.at(-1);
    if (last && last.to === slot.from) last.to = slot.to;
    else windows.push({ from: slot.from, to: slot.to });
  }
  return windows.filter(window => minutes(window.to) - minutes(window.from) >= duration);
}
